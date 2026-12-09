/**
 * The hand-step register port's orchestration over plain fake seams — an in-memory table and a settable pair of old
 * files — so every branch of the import, the witness and the outage refusal runs without a database.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { HandStepErrors } from "../../../hand/errors.js";
import { type HandImportRecord, homeFileHandRegisterOf } from "../../../hand/registerHomeFiles.js";
import {
  type HandRegisterDecision,
  type HandRegisterRows,
  type HandRegisterSeams,
  type HandShotWrite,
  storeHandRegisterPort,
} from "../../../hand/registerPort.js";
import { type FoundHandShot, handShotImportSource } from "../../../hand/shotHomeImport.js";
import { buildHandStep } from "../../../hand/step.js";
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

/** A PNG header declaring 1440x900 — all a picture's checks read — and its name. */
const PICTURE = (() => {
  const bytes = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]).copy(
    bytes,
  );
  bytes.writeUInt32BE(1440, 16);
  bytes.writeUInt32BE(900, 20);
  return { body: bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
})();

/** A real posting carrying {@link PICTURE}, as a register line. */
const PICTURED_LINE = JSON.stringify({
  kind: "posted",
  step: unwrap(
    buildHandStep({
      draft: {
        id: "gcloud-signin",
        postedBy: "workspace:129",
        postedIso: "2026-11-02T08:50:27.957Z",
        shot: {
          boxes: [{ height: 36, label: "Sign in", width: 320, x: 40, y: 120 }],
          height: 900,
          sha256: PICTURE.sha256,
          width: 1440,
        },
        unblocks: "handover run datadog-monitor-deploy",
        url: "https://console.cloud.google.com/",
        what: "Sign in to Google Cloud so the monitor deploy can finish",
        witness: "slopweaver hand done gcloud-signin",
      },
    }),
  ),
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
  /** The pictures table, by digest. */
  shots: Map<string, Buffer>;
  /** How many pictures the shot import's marker claims, `undefined` before it ran. */
  shotMarker: number | undefined;
  /** Each set of digests the old pictures were read for. */
  shotReads: string[][];
}

/** The old files the fake `readHomeFiles` reads — reassignable between operations, as the real files are. */
interface FakeFiles {
  register: Buffer | null;
  sidecar: Buffer | null;
  /** The old pictures directory, by digest. */
  shots?: Map<string, Buffer>;
}

/** A store with nothing in it and nothing yet done. */
function emptyStore(): FakeStore {
  return {
    claims: 0,
    closes: 0,
    imported: 0,
    lines: [],
    marked: undefined,
    opens: 0,
    retirements: [],
    shotMarker: undefined,
    shotReads: [],
    shots: new Map(),
  };
}

/** The shot import's marker rows over `store`. */
function fakeShotImport({ store }: { store: FakeStore }): HandRegisterRows["shotImport"] {
  return {
    claim: async ({ source }: { source: ImportSource<HandShotWrite> }) => {
      if (store.shotMarker !== undefined) {
        return ok(false);
      }
      const records = source.state === "present" ? source.records : [];
      store.shotMarker = records.length;
      for (const { sha256, body } of records) {
        store.shots.set(sha256, body);
      }
      return ok(true);
    },
    marker: async () => {
      if (store.shotMarker === undefined) {
        return ok(undefined);
      }
      const marker: ImportMarker = { records: store.shotMarker, tableHasRows: store.shots.size > 0 };
      return ok(marker);
    },
  };
}

/** The rows one open connection offers, over `store`. */
function fakeRows({ store }: { store: FakeStore }): HandRegisterRows {
  return {
    shotImport: fakeShotImport({ store }),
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
      for (const { sha256, body } of write.shots) {
        store.shots.set(sha256, body);
      }
      return ok(ok(write.answer));
    },
  };
}

/** The pictures the old directory holds for some digests, as the import's pure source sees them. */
function oldShots({ files, digests }: { files: FakeFiles; digests: readonly string[] }): readonly FoundHandShot[] {
  return digests.map((sha256) => {
    const held = files.shots?.get(sha256);
    if (held === undefined) {
      return { bytes: null, sha256 };
    }
    return { bytes: held, sha256 };
  });
}

/** The seams over a store and a pair of old files. */
function seamsOver({ store, files }: { store: FakeStore; files: FakeFiles }): HandRegisterSeams {
  return {
    connect: async () => {
      store.opens += 1;
      return ok(fakeRows({ store }));
    },
    readHomeFiles: () => ok(homeFileHandRegisterOf({ register: files.register, sidecar: files.sidecar })),
    readHomeShots: ({ digests }) => {
      store.shotReads.push([...digests]);
      return ok(handShotImportSource({ found: oldShots({ digests, files }) }));
    },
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
        decide: () => ok({ answer: "wrote", lines: [LINE_TWO], retirements: [], shots: [] }),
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
      await port.commit({
        decide: () => ok({ answer: "wrote", lines: [LINE_TWO], retirements: [], shots: [] }),
        home: "/h",
      }),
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
    readHomeShots: () => ok({ state: "absent" }),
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
        return ok({ answer: "wrote", lines: [LINE_ONE], retirements: [], shots: [] });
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
      readHomeShots: unreachable.readHomeShots,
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
          return ok({ answer: "ok", lines: [LINE_TWO], retirements: [RETIREMENT], shots: [] });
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

  it("records the pictures a decision emits beside its lines", async () => {
    const store = emptyStore();
    const port = storeHandRegisterPort({ seams: seamsOver({ files: { register: null, sidecar: null }, store }) });

    unwrap(
      await port.commit({
        decide: () => ok({ answer: "ok", lines: [PICTURED_LINE], retirements: [], shots: [PICTURE] }),
        home: "/h",
      }),
    );

    expect([...store.shots.entries()]).toEqual([[PICTURE.sha256, PICTURE.body]]);
  });
});

describe("storeHandRegisterPort — the old pictures", () => {
  it("imports a picture the register names once, after the register, and never reads the directory again", async () => {
    const store = emptyStore();
    const files: FakeFiles = {
      register: Buffer.from(`${PICTURED_LINE}\n`),
      shots: new Map([[PICTURE.sha256, PICTURE.body]]),
      sidecar: null,
    };
    const port = storeHandRegisterPort({ seams: seamsOver({ files, store }) });

    unwrap(await port.read({ home: "/h" }));
    unwrap(await port.read({ home: "/h" }));

    expect(store.shotReads).toEqual([[PICTURE.sha256]]);
    expect([...store.shots.entries()]).toEqual([[PICTURE.sha256, PICTURE.body]]);
    expect(store.shotMarker).toBe(1);
  });

  it("imports the pictures of a register an earlier build already imported, on its next operation", async () => {
    const store = emptyStore();
    store.marked = { state: "absent" };
    store.lines.push({ line: Buffer.from(PICTURED_LINE), lineNumber: 1 });
    const files: FakeFiles = {
      register: null,
      shots: new Map([[PICTURE.sha256, PICTURE.body]]),
      sidecar: null,
    };

    unwrap(await storeHandRegisterPort({ seams: seamsOver({ files, store }) }).read({ home: "/h" }));

    expect(store.claims).toBe(0);
    expect([...store.shots.keys()]).toEqual([PICTURE.sha256]);
  });

  it("imports nothing for a named picture that is missing or corrupt, and the register still reads", async () => {
    const store = emptyStore();
    const files: FakeFiles = {
      register: Buffer.from(`${PICTURED_LINE}\n`),
      shots: new Map([[PICTURE.sha256, Buffer.from("not the posted bytes")]]),
      sidecar: null,
    };

    const stored = unwrap(await storeHandRegisterPort({ seams: seamsOver({ files, store }) }).read({ home: "/h" }));

    expect(stored.lines.length).toBe(1);
    expect(store.shots.size).toBe(0);
    expect(store.shotMarker).toBe(0);
  });

  it("refuses an operation when the old pictures will not read, settling nothing", async () => {
    const store = emptyStore();
    const files: FakeFiles = { register: Buffer.from(`${PICTURED_LINE}\n`), sidecar: null };
    const seams: HandRegisterSeams = {
      ...seamsOver({ files, store }),
      readHomeShots: ({ home }) =>
        err(HandStepErrors.storeUnreadable({ cause: "EACCES", path: `${home}/hand-steps/shots` })),
    };

    const error = unwrapErr(await storeHandRegisterPort({ seams }).read({ home: "/h" }));

    expect(error.code).toBe("STORE_UNREADABLE");
    expect(store.shotMarker).toBe(undefined);
  });
});
