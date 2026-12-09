/**
 * The hand-step register port's orchestration over plain fake seams — an in-memory table and a settable pair of old
 * files — so every branch of the import, the witness and the outage refusal runs without a database.
 */
import { describe, expect, it } from "vitest";

import { HandStepErrors } from "../../../hand/errors.js";
import { type HandImportRecord, homeFileHandRegisterOf } from "../../../hand/registerHomeFiles.js";
import {
  type HandRegisterDecision,
  type HandRegisterRows,
  type HandRegisterSeams,
  storeHandRegisterPort,
} from "../../../hand/registerPort.js";
import type { StoredHandLine } from "../../../hand/storedRegister.js";
import { unsetFieldAsNull } from "../../../lib/absent.js";
import { err, ok, unwrap, unwrapErr } from "../../../lib/result.js";
import type { ImportMarker, ImportSource, MarkedSource } from "../../../store/registerImport.js";

const LINE_ONE = '{"kind":"posted","step":"one"}';
const LINE_TWO = '{"kind":"posted","step":"two"}';
/** A well-formed retirement line: the import carries only those, as the file reader honoured only those. */
const RETIREMENT = JSON.stringify({
  bySession: null,
  kind: "unreadable-line-retired",
  lineNumber: 1,
  lineSha256: "a".repeat(64),
  reason: "settled by a later line",
  retiredIso: "2026-12-09T00:00:00.000Z",
  settledByLine: 2,
  settledByLineSha256: "b".repeat(64),
  sourceSha256: "c".repeat(64),
  stepId: "gcloud-signin",
});

/** What the fake store holds, and how often it was touched. */
interface FakeStore {
  marked: MarkedSource | undefined;
  imported: number;
  lines: StoredHandLine[];
  retirements: string[];
  claims: number;
  closes: number;
  opens: number;
}

/** The old files the fake `readHomeFiles` reads — reassignable between operations, as the real files are. */
interface FakeFiles {
  register: Buffer | null;
  sidecar: Buffer | null;
}

/** A store with nothing in it and nothing yet done. */
function emptyStore(): FakeStore {
  return { claims: 0, closes: 0, imported: 0, lines: [], marked: undefined, opens: 0, retirements: [] };
}

/** The rows one open connection offers, over `store`. */
function fakeRows({ store }: { store: FakeStore }): HandRegisterRows {
  return {
    claim: async ({ source }: { source: ImportSource<HandImportRecord> }) => {
      if (store.marked !== undefined) {
        return ok(false);
      }
      store.claims += 1;
      if (source.state === "absent") {
        store.marked = { state: "absent" };
        return ok(true);
      }
      store.marked = { state: "present", witness: unsetFieldAsNull({ key: "witness", record: source }) };
      for (const record of source.records) {
        store.imported += 1;
        if (record.kind === "line") {
          store.lines.push({ line: record.line, lineNumber: record.lineNumber });
        } else {
          store.retirements.push(record.body);
        }
      }
      return ok(true);
    },
    close: async () => {
      store.closes += 1;
    },
    markedSource: async () => ok(store.marked),
    marker: async () => {
      if (store.marked === undefined) {
        return ok(undefined);
      }
      const marker: ImportMarker = {
        records: store.imported,
        tableHasRows: store.lines.length + store.retirements.length > 0,
      };
      return ok(marker);
    },
    readAll: async () => ok({ lines: store.lines, retirements: store.retirements }),
    write: async <Answer, E>({ decide }: { decide: HandRegisterDecision<Answer, E> }) => {
      const decided = decide({ lines: store.lines, retirements: store.retirements });
      if (decided.isErr()) {
        return ok(err(decided.error));
      }
      const write = decided.value;
      for (const line of write.lines) {
        store.lines.push({ line: Buffer.from(line), lineNumber: store.lines.length + 1 });
      }
      store.retirements.push(...write.retirements);
      return ok(ok(write.answer));
    },
  };
}

/** The seams over a store and a pair of old files. */
function seamsOver({ store, files }: { store: FakeStore; files: FakeFiles }): HandRegisterSeams {
  return {
    connect: async () => {
      store.opens += 1;
      return ok(fakeRows({ store }));
    },
    readHomeFiles: () => ok(homeFileHandRegisterOf({ register: files.register, sidecar: files.sidecar })),
  };
}

describe("storeHandRegisterPort — the import", () => {
  it("imports the old files once, then answers every read from the table", async () => {
    const store = emptyStore();
    const files: FakeFiles = {
      register: Buffer.from(`${LINE_ONE}\n\n${LINE_TWO}\n`),
      sidecar: Buffer.from(`${RETIREMENT}\n`),
    };
    const port = storeHandRegisterPort({ seams: seamsOver({ files, store }) });

    const first = unwrap(await port.read({ home: "/h" }));
    const second = unwrap(await port.read({ home: "/h" }));

    expect(store.claims).toBe(1);
    expect(first.lines.map((entry) => [entry.lineNumber, entry.line.toString("utf8")])).toEqual([
      [1, LINE_ONE],
      [3, LINE_TWO],
    ]);
    expect(first.retirements).toEqual([RETIREMENT]);
    expect(second).toEqual(first);
  });

  it("reads an empty register when neither old file was ever there, importing nothing", async () => {
    const store = emptyStore();
    const port = storeHandRegisterPort({ seams: seamsOver({ files: { register: null, sidecar: null }, store }) });

    const stored = unwrap(await port.read({ home: "/h" }));

    expect(stored).toEqual({ lines: [], retirements: [] });
    expect(store.marked).toEqual({ state: "absent" });
  });

  it("imports on a first WRITE too, so a write before any read cannot strand the old history", async () => {
    const store = emptyStore();
    const files: FakeFiles = { register: Buffer.from(`${LINE_ONE}\n`), sidecar: null };
    const port = storeHandRegisterPort({ seams: seamsOver({ files, store }) });

    const answer = unwrap(
      await port.commit({
        decide: () => ok({ answer: "wrote", lines: [LINE_TWO], retirements: [] }),
        home: "/h",
      }),
    );

    expect(answer).toBe("wrote");
    expect(store.claims).toBe(1);
    expect(store.lines.map((entry) => [entry.lineNumber, entry.line.toString("utf8")])).toEqual([
      [1, LINE_ONE],
      [2, LINE_TWO],
    ]);
  });
});

describe("storeHandRegisterPort — the witness", () => {
  it("refuses REGISTER_HOME_FILE_CHANGED when the old register changed after the import", async () => {
    const store = emptyStore();
    const files: FakeFiles = { register: Buffer.from(`${LINE_ONE}\n`), sidecar: null };
    const port = storeHandRegisterPort({ seams: seamsOver({ files, store }) });
    unwrap(await port.read({ home: "/h" }));

    files.register = Buffer.from(`${LINE_ONE}\n${LINE_TWO}\n`);
    const error = unwrapErr(await port.read({ home: "/h" }));

    expect(error.code).toBe("REGISTER_HOME_FILE_CHANGED");
  });

  it("refuses a write over a changed sidecar too, writing nothing", async () => {
    const store = emptyStore();
    const files: FakeFiles = { register: Buffer.from(`${LINE_ONE}\n`), sidecar: null };
    const port = storeHandRegisterPort({ seams: seamsOver({ files, store }) });
    unwrap(await port.read({ home: "/h" }));

    files.sidecar = Buffer.from(`${RETIREMENT}\n`);
    const error = unwrapErr(
      await port.commit({ decide: () => ok({ answer: "wrote", lines: [LINE_TWO], retirements: [] }), home: "/h" }),
    );

    expect(error.code).toBe("REGISTER_HOME_FILE_CHANGED");
    expect(store.lines.length).toBe(1);
  });

  it("accepts an old register that was retired after the import", async () => {
    const store = emptyStore();
    const files: FakeFiles = { register: Buffer.from(`${LINE_ONE}\n`), sidecar: null };
    const port = storeHandRegisterPort({ seams: seamsOver({ files, store }) });
    unwrap(await port.read({ home: "/h" }));

    files.register = null;
    const stored = unwrap(await port.read({ home: "/h" }));

    expect(stored.lines.length).toBe(1);
  });
});

describe("storeHandRegisterPort — a store that cannot be reached", () => {
  const unreachable: HandRegisterSeams = {
    connect: async () =>
      err(HandStepErrors.registerStoreUnavailable({ doing: "be opened", reason: "connection refused" })),
    readHomeFiles: () => ok(homeFileHandRegisterOf({ register: null, sidecar: null })),
  };

  it("refuses a read REGISTER_STORE_UNAVAILABLE and never answers an empty register", async () => {
    const result = await storeHandRegisterPort({ seams: unreachable }).read({ home: "/h" });

    expect(result.isErr()).toBe(true);
    expect(unwrapErr(result).code).toBe("REGISTER_STORE_UNAVAILABLE");
  });

  it("refuses a write REGISTER_STORE_UNAVAILABLE without deciding anything", async () => {
    let decided = 0;
    const result = await storeHandRegisterPort({ seams: unreachable }).commit({
      decide: () => {
        decided += 1;
        return ok({ answer: "wrote", lines: [LINE_ONE], retirements: [] });
      },
      home: "/h",
    });

    expect(unwrapErr(result).code).toBe("REGISTER_STORE_UNAVAILABLE");
    expect(decided).toBe(0);
  });

  it("names a connect that THROWS the same refusal", async () => {
    const throwing: HandRegisterSeams = {
      connect: async () => {
        throw new Error("socket closed");
      },
      readHomeFiles: unreachable.readHomeFiles,
    };

    const error = unwrapErr(await storeHandRegisterPort({ seams: throwing }).read({ home: "/h" }));

    expect(error.code).toBe("REGISTER_STORE_UNAVAILABLE");
    expect(error.message).toContain("socket closed");
  });
});

describe("storeHandRegisterPort — a write", () => {
  it("hands decide the register as it stands and inserts what it returns, closing the connection", async () => {
    const store = emptyStore();
    const files: FakeFiles = { register: Buffer.from(`${LINE_ONE}\n`), sidecar: null };
    const port = storeHandRegisterPort({ seams: seamsOver({ files, store }) });
    let seen = 0;

    const answer = unwrap(
      await port.commit({
        decide: (stored) => {
          seen = stored.lines.length;
          return ok({ answer: "ok", lines: [LINE_TWO], retirements: [RETIREMENT] });
        },
        home: "/h",
      }),
    );

    expect(answer).toBe("ok");
    expect(seen).toBe(1);
    expect(store.lines.length).toBe(2);
    expect(store.retirements).toEqual([RETIREMENT]);
    expect(store.closes).toBe(store.opens);
  });

  it("returns a refused decision's own error and writes nothing", async () => {
    const store = emptyStore();
    const port = storeHandRegisterPort({ seams: seamsOver({ files: { register: null, sidecar: null }, store }) });

    const result = await port.commit({
      decide: () => err(HandStepErrors.unknownStep({ id: "gone" })),
      home: "/h",
    });

    expect(unwrapErr(result)).toEqual(HandStepErrors.unknownStep({ id: "gone" }));
    expect(store.lines).toEqual([]);
  });
});
