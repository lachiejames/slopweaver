/**
 * The dispatch register over the store, proven over the in-memory ledger with the real import: a settlement is an
 * APPEND of the same id, and the reader folds the stored lines by id with the last write winning — the fold and its
 * sticky rules unchanged from the file it was. The retired file is imported once and a later append to it is lost;
 * an outage is the typed refusal and never reads the file.
 *
 * The fold into the capacity document's dispatch block is here too, because it reads the same register.
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { DISK_UNRELIEVED_LABEL, DISK_UNRELIEVED_SIGNATURE } from "../../../../live/machine/anomaly.js";
import { dispatchBlockFor } from "../../../../live/machine/dispatchBlock.js";
import { MachineDispatchStoreErrors } from "../../../../live/machine/dispatchErrors.js";
import type { DispatchRow } from "../../../../live/machine/dispatchRow.js";
import {
  coveringDispatches,
  liveDispatchSignatures,
  openDispatches,
  REGISTERED_LIVE_SECONDS,
  readDispatchRows,
  rowsForSignature,
} from "../../../../live/machine/dispatchStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../ledgerFake.js";
import { type InMemoryMachineDispatches, inMemoryMachineDispatches } from "../../../machineDispatchFake.js";

const SIGNATURE = "hold+single-process|bfs|foreign";

let home = "";
let dispatches: InMemoryMachineDispatches;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dispatch-store-"));
  dispatches = inMemoryMachineDispatches();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** One row, with only what a case varies overridden. */
function row(over: Partial<DispatchRow> = {}): DispatchRow {
  return {
    id: "d1",
    load1: 45.9,
    observedIso: "2026-09-19T09:00:00.000Z",
    seated: { kind: "seated", slug: "investigate-bfs", workspace: "workspace:9" },
    settled: undefined,
    signature: SIGNATURE,
    subject: { kill: "kill 4242", label: "bfs", sessionId: undefined, tree: [], why: "bfs at 301.2% cpu" },
    triggers: ["hold", "single-process"],
    ...over,
  };
}

/** Where the retired register file sat. */
const retiredPath = (): string => stateHomePaths({ home }).live.machine.dispatchesJsonl;

/** Write lines where the retired register file sat, one per line. */
function plantRetired({ lines }: { lines: readonly string[] }): void {
  mkdirSync(dirname(retiredPath()), { recursive: true });
  writeFileSync(retiredPath(), `${lines.join("\n")}\n`);
}

/** Append one row through the port, failing the test on a refusal. */
async function append({ entry }: { entry: DispatchRow }): Promise<void> {
  unwrap(await dispatches.port.append({ home, row: entry }));
}

/** Every row the register folds to. */
async function rows(): Promise<readonly DispatchRow[]> {
  return unwrap(await readDispatchRows({ dispatches: dispatches.port, home }));
}

describe("readDispatchRows", () => {
  it("reports an empty register for a fresh install, rather than a failure", async () => {
    expect(await rows()).toStrictEqual([]);
  });

  it("never lets a stale registered line replace the seat the spawn already reported", async () => {
    const registered = row({
      seated: { kind: "registered", sinceIso: "2026-09-19T09:00:05.000Z", slug: "investigate-bfs" },
    });
    const settlement = {
      atIso: "2026-09-19T09:02:00.000Z",
      witness: "settled off a read taken before the spawn reported",
    };
    await append({ entry: registered });
    await append({ entry: row() });
    await append({ entry: { ...registered, settled: settlement } });

    expect(await rows()).toStrictEqual([{ ...row(), settled: settlement }]);
  });

  it("never lets a later unsettled line re-open a settled row — the watch's final append lands after a settle", async () => {
    const registered = row({
      seated: { kind: "registered", sinceIso: "2026-09-19T09:00:05.000Z", slug: "investigate-bfs" },
    });
    const settlement = { atIso: "2026-09-19T09:02:00.000Z", witness: "the machine, not one session" };
    await append({ entry: registered });
    await append({ entry: { ...registered, settled: settlement } });
    await append({ entry: row() });

    expect(await rows()).toStrictEqual([{ ...row(), settled: settlement }]);
  });

  it("round-trips an appended row", async () => {
    expect(unwrap(await dispatches.port.append({ home, row: row() }))).toBe(undefined);

    expect(await rows()).toStrictEqual([row()]);
  });

  it("orders rows newest observation first", async () => {
    await append({ entry: row({ id: "d1", observedIso: "2026-09-19T09:00:00.000Z" }) });
    await append({ entry: row({ id: "d3", observedIso: "2026-09-19T11:00:00.000Z" }) });
    await append({ entry: row({ id: "d2", observedIso: "2026-09-19T10:00:00.000Z" }) });

    expect((await rows()).map((entry) => entry.id)).toStrictEqual(["d3", "d2", "d1"]);
  });

  it("folds a settlement written as a second append of the same id, keeping both lines", async () => {
    const settled = { atIso: "2026-09-19T09:40:00.000Z", witness: "killed the bfs; load back to 3.1" };
    await append({ entry: row() });
    await append({ entry: row({ settled }) });

    expect(await rows()).toStrictEqual([row({ settled })]);
    expect(dispatches.ledger.store.lines.length).toBe(2);
  });

  it("skips and counts an unparseable line and an incomplete row rather than blinding the gate to every good one", async () => {
    plantRetired({ lines: [JSON.stringify(row()), "{ not json", '{"id":"d9"}', JSON.stringify(row({ id: "d2" }))] });

    expect(unwrap(await dispatches.port.readAll({ home }))).toStrictEqual({
      rows: [row(), row({ id: "d2" })],
      unreadable: 2,
    });
  });

  it("counts a line that is not UTF-8 as unreadable", async () => {
    const torn = inMemoryMachineDispatches({ seed: [JSON.stringify(row())] });
    torn.ledger.store.lines.push({
      importLineNumber: null,
      importSource: null,
      line: Buffer.from([0x7b, 0xe2, 0x82]),
      recordedAt: new Date("2026-12-09T00:00:00.000Z"),
      seq: torn.ledger.store.nextSeq,
      stream: "",
      uniqueKey: undefined,
    });

    expect(unwrap(await torn.port.readAll({ home }))).toStrictEqual({ rows: [row()], unreadable: 1 });
  });
});

describe("the retired register file", () => {
  it("is imported once, line for line, and a later append to it is ignored", async () => {
    const settled = { atIso: "2026-09-19T09:40:00.000Z", witness: "reaped" };
    plantRetired({ lines: [JSON.stringify(row()), JSON.stringify(row({ settled }))] });

    expect(await rows()).toStrictEqual([row({ settled })]);
    expect(dispatches.ledger.store.marker).toStrictEqual({ records: 2 });

    appendFileSync(retiredPath(), `${JSON.stringify(row({ id: "late" }))}\n`);

    expect((await rows()).map((entry) => entry.id)).toStrictEqual(["d1"]);
    expect(dispatches.ledger.store.lines.length).toBe(2);
  });

  it("takes an append after the import into the same fold", async () => {
    plantRetired({ lines: [JSON.stringify(row())] });
    const settled = { atIso: "2026-09-19T09:40:00.000Z", witness: "settled after the move" };

    await append({ entry: row({ settled }) });

    expect(await rows()).toStrictEqual([row({ settled })]);
  });

  it("refuses an outage as the typed refusal and never reads the different file left in place", async () => {
    plantRetired({ lines: [JSON.stringify(row({ id: "only-in-the-file" }))] });
    dispatches.ledger.failNext({ code: "storeUnavailable" });

    expect(unwrapErr(await readDispatchRows({ dispatches: dispatches.port, home }))).toStrictEqual(
      MachineDispatchStoreErrors.storeUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON }),
    );
    expect(dispatches.ledger.store.lines.length).toBe(0);
    expect(dispatches.ledger.store.marker).toBe(undefined);
  });

  it("refuses an append on an outage, writing nothing", async () => {
    dispatches.ledger.failNext({ code: "storeUnavailable" });

    expect(unwrapErr(await dispatches.port.append({ home, row: row() })).code).toBe(
      "MACHINE_DISPATCHES_STORE_UNAVAILABLE",
    );
    expect(dispatches.ledger.store.lines.length).toBe(0);
  });
});

describe("openDispatches, coveringDispatches and rowsForSignature", () => {
  it("selects only the rows nobody has settled", () => {
    const listed = [row(), row({ id: "d2", settled: { atIso: "2026-09-19T09:40:00.000Z", witness: "reaped" } })];

    expect(openDispatches({ rows: listed }).map((entry) => entry.id)).toStrictEqual(["d1"]);
  });

  it("counts only a SEATED open row as covering — a failed spawn or a backed-off seat is not", () => {
    const listed = [
      row(),
      row({ id: "d2", seated: { kind: "none", why: "board row registered, but cmux spawn failed: not running" } }),
      row({ id: "d3", seated: { kind: "none", why: "seat backed off until 2026-09-19T09:05:00.000Z" } }),
    ];

    expect(openDispatches({ rows: listed }).map((entry) => entry.id)).toStrictEqual(["d1", "d2", "d3"]);
    expect(coveringDispatches({ rows: listed }).map((entry) => entry.id)).toStrictEqual(["d1"]);
  });

  it("counts a settled row as neither open nor covering, even though it seated a session", () => {
    const listed = [row({ settled: { atIso: "2026-09-19T09:40:00.000Z", witness: "killed it" } })];

    expect(coveringDispatches({ rows: listed })).toStrictEqual([]);
  });

  it("selects only the rows carrying one signature", () => {
    const listed = [row(), row({ id: "d2", signature: "process-count|session abc|abc" })];

    expect(rowsForSignature({ rows: listed, signature: SIGNATURE }).map((entry) => entry.id)).toStrictEqual(["d1"]);
  });
});

describe("dispatchBlockFor", () => {
  /** What {@link row}'s default carries into the document as an investigation. */
  const INVESTIGATION = {
    id: "d1",
    observedIso: "2026-09-19T09:00:00.000Z",
    slug: "investigate-bfs",
    subject: { label: "bfs", why: "bfs at 301.2% cpu" },
    triggers: ["hold", "single-process"],
  };

  /** The block at `nowIso`, failing the test on a refusal. */
  async function blockAt({ nowIso }: { nowIso: string }): Promise<Awaited<ReturnType<typeof dispatchBlockFor>>> {
    return dispatchBlockFor({ dispatches: dispatches.port, home, nowIso });
  }

  it("reports nothing open on an empty register", async () => {
    expect(unwrap(await blockAt({ nowIso: "2026-09-19T09:00:00.000Z" }))).toStrictEqual({
      backoffSeconds: 0,
      covering: 0,
      diskUnrelievedCovering: 0,
      investigations: [],
      investigationsOmitted: 0,
      open: 0,
      subject: "",
    });
  });

  it("refuses an unreadable register as the refusal, never zeros", async () => {
    dispatches.ledger.failNext({ code: "storeUnavailable" });

    expect(unwrapErr(await blockAt({ nowIso: "2026-09-19T09:00:00.000Z" }))).toStrictEqual(
      MachineDispatchStoreErrors.storeUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON }),
    );
  });

  it("names the newest open row's subject and the seconds until its signature may be re-seated", async () => {
    await append({ entry: row() });

    expect(unwrap(await blockAt({ nowIso: "2026-09-19T09:01:00.000Z" }))).toStrictEqual({
      backoffSeconds: 240,
      covering: 1,
      diskUnrelievedCovering: 0,
      investigations: [INVESTIGATION],
      investigationsOmitted: 0,
      open: 1,
      subject: "bfs",
    });
  });

  it("reports no backoff once the window has elapsed, with the row still open", async () => {
    await append({ entry: row() });

    expect(unwrap(await blockAt({ nowIso: "2026-09-19T09:30:00.000Z" }))).toStrictEqual({
      backoffSeconds: 0,
      covering: 1,
      diskUnrelievedCovering: 0,
      investigations: [INVESTIGATION],
      investigationsOmitted: 0,
      open: 1,
      subject: "bfs",
    });
  });

  it("carries the newest five covering rows and counts the rest, never an uncovering one", async () => {
    for (const hour of [1, 2, 3, 4, 5, 6, 7]) {
      await append({ entry: row({ id: `d${String(hour)}`, observedIso: `2026-09-19T0${String(hour)}:00:00.000Z` }) });
    }
    await append({
      entry: row({
        id: "failed",
        observedIso: "2026-09-19T08:00:00.000Z",
        seated: { kind: "none", why: "spawn failed" },
      }),
    });

    const block = unwrap(await blockAt({ nowIso: "2026-09-19T09:30:00.000Z" }));

    expect(block.investigations!.map((entry) => entry.id)).toStrictEqual(["d7", "d6", "d5", "d4", "d3"]);
    expect(block.investigationsOmitted).toBe(2);
    expect(block.covering).toBe(7);
    expect(block.open).toBe(8);
  });

  it("reports an open row whose spawn FAILED as open but covering nothing", async () => {
    // The shape the gate refuses on: the fleet tried to investigate, could not, and the alert still stands.
    await append({
      entry: row({ seated: { kind: "none", why: "board row registered, but cmux spawn failed: not running" } }),
    });

    expect(unwrap(await blockAt({ nowIso: "2026-09-19T09:30:00.000Z" }))).toStrictEqual({
      backoffSeconds: 0,
      covering: 0,
      diskUnrelievedCovering: 0,
      investigations: [],
      investigationsOmitted: 0,
      open: 1,
      subject: "bfs",
    });
  });

  it("counts a seated row on the disk-unrelieved signature as disk coverage, and a CPU seat or an unseated disk row as none", async () => {
    const diskSubject = { kill: undefined, label: DISK_UNRELIEVED_LABEL, sessionId: undefined, tree: [], why: "disk" };
    await append({ entry: row() });
    await append({
      entry: row({
        id: "disk-seated",
        signature: DISK_UNRELIEVED_SIGNATURE,
        subject: diskSubject,
        triggers: ["disk-unrelieved"],
      }),
    });
    await append({
      entry: row({
        id: "disk-backed-off",
        seated: { kind: "none", why: "backoff" },
        signature: DISK_UNRELIEVED_SIGNATURE,
        subject: diskSubject,
        triggers: ["disk-unrelieved"],
      }),
    });

    const block = unwrap(await blockAt({ nowIso: "2026-09-19T09:30:00.000Z" }));

    expect(block.covering).toBe(2);
    expect(block.diskUnrelievedCovering).toBe(1);
  });

  it("never counts a row whose signature says disk while its triggers say CPU — the third review's counterexample", async () => {
    await append({ entry: row({ id: "forged", signature: DISK_UNRELIEVED_SIGNATURE, triggers: ["single-process"] }) });

    const block = unwrap(await blockAt({ nowIso: "2026-09-19T09:30:00.000Z" }));

    expect(block.covering).toBe(1);
    expect(block.diskUnrelievedCovering).toBe(0);
  });

  it("stops counting a row once it is settled", async () => {
    await append({ entry: row() });
    await append({ entry: row({ settled: { atIso: "2026-09-19T09:05:00.000Z", witness: "killed it" } }) });

    expect(unwrap(await blockAt({ nowIso: "2026-09-19T09:06:00.000Z" }))).toStrictEqual({
      backoffSeconds: 0,
      covering: 0,
      diskUnrelievedCovering: 0,
      investigations: [],
      investigationsOmitted: 0,
      open: 0,
      subject: "",
    });
  });
});

describe("liveDispatchSignatures", () => {
  const nowMs = Date.parse("2026-09-19T09:10:00.000Z");
  const registeredAt = ({ sinceIso }: { sinceIso: string }): DispatchRow =>
    row({ id: sinceIso, seated: { kind: "registered", sinceIso, slug: "investigate-bfs" } });

  it("holds a signature on an open SEATED row", () => {
    expect([...liveDispatchSignatures({ nowMs, rows: [row()] })]).toStrictEqual([SIGNATURE]);
  });

  it("holds it on a REGISTERED row inside the window — its spawn may yet boot, and a second seat duplicates it", () => {
    const sinceIso = new Date(nowMs - (REGISTERED_LIVE_SECONDS - 1) * 1000).toISOString();

    expect([...liveDispatchSignatures({ nowMs, rows: [registeredAt({ sinceIso })] })]).toStrictEqual([SIGNATURE]);
  });

  it("releases it once the window lapses, so a spawn that really died cannot hold its signature forever", () => {
    const sinceIso = new Date(nowMs - REGISTERED_LIVE_SECONDS * 1000).toISOString();

    expect([...liveDispatchSignatures({ nowMs, rows: [registeredAt({ sinceIso })] })]).toStrictEqual([]);
  });

  it("never holds it on a settled row or a row with no seat", () => {
    const listed = [
      row({ settled: { atIso: "2026-09-19T09:05:00.000Z", witness: "gone" } }),
      row({ id: "d2", seated: { kind: "none", why: "backoff" } }),
    ];

    expect([...liveDispatchSignatures({ nowMs, rows: listed })]).toStrictEqual([]);
  });

  it("does not count a registered row as COVERING — a spawn nobody confirmed covers nothing", () => {
    expect(coveringDispatches({ rows: [registeredAt({ sinceIso: "2026-09-19T09:09:00.000Z" })] })).toStrictEqual([]);
  });
});
