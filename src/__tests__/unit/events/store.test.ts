/**
 * The supervisor stream in the store (`src/events/store.ts`), over the in-memory ledger and cursor register running
 * the REAL orchestration and the REAL retired-file import (`src/__tests__/supervisorEventFake.ts`).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { SupervisorEventStoreErrors } from "../../../events/errors.js";
import { type ListenerStreamEvent, type RecipeStreamEvent, supervisorEventLine } from "../../../events/event.js";
import { publishSupervisorEvent, readSupervisorEventsTail } from "../../../events/store.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../ledgerFake.js";
import { inMemorySupervisorEvents } from "../../supervisorEventFake.js";

// Every fixture directory this file has minted, so `afterEach` can remove them.
const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-events-"));
  fixtureDirs.push(dir);
  return dir;
};

const listener = (over: Partial<ListenerStreamEvent> = {}): ListenerStreamEvent => ({
  armId: "a1b2c3d4",
  atIso: "2026-08-23T03:00:00.000Z",
  kind: "armed",
  pid: 4242,
  source: "listener",
  why: "the Slack listener is up",
  ...over,
});

const recipe = (over: Partial<RecipeStreamEvent> = {}): RecipeStreamEvent => ({
  atIso: "2026-08-23T03:01:00.000Z",
  kind: "completed",
  runId: "run-9",
  slotHash: "slot-7",
  source: "recipe-scheduler",
  why: "a recipe slot completed",
  ...over,
});

/** Write the retired stream file, and any retired cursors, under a home. */
const retired = ({
  dir,
  stream,
  cursors = {},
}: {
  dir: string;
  stream: string;
  cursors?: Readonly<Record<string, string>>;
}): void => {
  const paths = stateHomePaths({ home: dir }).live.events;
  mkdirSync(paths.cursorsDir, { recursive: true });
  writeFileSync(paths.streamJsonl, stream);
  for (const [name, body] of Object.entries(cursors)) {
    writeFileSync(join(paths.cursorsDir, `${name}.json`), body);
  }
};

describe("reading a home that has never published", () => {
  it("is an empty read at seq zero, not a fault", async () => {
    const { port } = inMemorySupervisorEvents();
    expect(unwrap(await port.readAfter({ afterSeq: 0, home: home(), limit: 10 }))).toStrictEqual({
      entries: [],
      gap: false,
      lastSeq: 0,
      unreadable: 0,
    });
  });
});

describe("append then read", () => {
  it("reads every event back in seq order", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    expect(unwrap(await port.append({ event: listener(), home: dir }))).toStrictEqual({ seq: 1 });
    expect(unwrap(await port.append({ event: recipe(), home: dir }))).toStrictEqual({ seq: 2 });
    expect(unwrap(await port.readAfter({ afterSeq: 0, home: dir, limit: 10 }))).toStrictEqual({
      entries: [
        { event: listener(), seq: 1 },
        { event: recipe(), seq: 2 },
      ],
      gap: false,
      lastSeq: 2,
      unreadable: 0,
    });
  });

  it("resumes after the seq it was handed, and a read at the end is empty there", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    unwrap(await port.append({ event: listener(), home: dir }));
    unwrap(await port.append({ event: recipe(), home: dir }));
    const after = unwrap(await port.readAfter({ afterSeq: 1, home: dir, limit: 10 }));
    expect(after.entries).toStrictEqual([{ event: recipe(), seq: 2 }]);
    expect(unwrap(await port.readAfter({ afterSeq: 2, home: dir, limit: 10 }))).toStrictEqual({
      entries: [],
      gap: false,
      lastSeq: 2,
      unreadable: 0,
    });
  });

  it("reports a GAP and restarts from the beginning when the position is past the end", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    unwrap(await port.append({ event: listener(), home: dir }));
    expect(unwrap(await port.readAfter({ afterSeq: 9, home: dir, limit: 10 }))).toStrictEqual({
      entries: [{ event: listener(), seq: 1 }],
      gap: true,
      lastSeq: 1,
      unreadable: 0,
    });
  });

  it("the tail is the newest lines, oldest first", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    for (const why of ["one", "two", "three"]) {
      unwrap(await port.append({ event: listener({ why }), home: dir }));
    }
    expect(unwrap(await readSupervisorEventsTail({ events: port, home: dir }))).toStrictEqual([
      listener({ why: "one" }),
      listener({ why: "two" }),
      listener({ why: "three" }),
    ]);
    expect(unwrap(await port.readTail({ home: dir, limit: 2 })).entries.map((entry) => entry.seq)).toStrictEqual([
      2, 3,
    ]);
  });
});

describe("the one-time import of the retired files", () => {
  it("imports every line verbatim, counts the ones that will not decode, and never reads the file again", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    retired({ dir, stream: `${supervisorEventLine({ event: listener() })}\nnot an event\n` });
    const first = unwrap(await port.readAfter({ afterSeq: 0, home: dir, limit: 10 }));
    expect(first).toStrictEqual({ entries: [{ event: listener(), seq: 1 }], gap: false, lastSeq: 2, unreadable: 1 });
    retired({ dir, stream: `${supervisorEventLine({ event: recipe() })}\n` });
    expect(unwrap(await port.readAfter({ afterSeq: 0, home: dir, limit: 10 }))).toStrictEqual(first);
  });

  it("turns a retired byte-offset cursor into the seq of the last line it had read", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    const one = `${supervisorEventLine({ event: listener() })}\n`;
    retired({
      cursors: {
        supervisor: JSON.stringify({ offset: Buffer.byteLength(one), recordedAtIso: "2026-08-23T03:05:00Z" }),
      },
      dir,
      stream: `${one}${supervisorEventLine({ event: recipe() })}\n`,
    });
    expect(unwrap(await port.readCursor({ home: dir, name: "supervisor" }))).toStrictEqual({
      afterSeq: 1,
      revision: 1,
    });
    expect(unwrap(await port.readAfter({ afterSeq: 1, home: dir, limit: 10 })).entries).toStrictEqual([
      { event: recipe(), seq: 2 },
    ]);
  });

  it("refuses the whole import, naming the file, when a retired cursor will not decode", async () => {
    const { port, ledger } = inMemorySupervisorEvents();
    const dir = home();
    retired({ cursors: { supervisor: "{not json" }, dir, stream: `${supervisorEventLine({ event: listener() })}\n` });
    expect(unwrapErr(await port.readAfter({ afterSeq: 0, home: dir, limit: 10 }))).toStrictEqual(
      SupervisorEventStoreErrors.importUnreadable({
        detail: "it is not JSON",
        source: join("live", "events", "cursors", "supervisor.json"),
      }),
    );
    expect(ledger.store.marker).toBe(undefined);
  });

  it("the cursor register opened before the stream refuses rather than claiming its marker over nothing", async () => {
    const { cursors } = inMemorySupervisorEvents();
    const dir = home();
    expect(unwrapErr(await cursors.get({ home: dir, key: "supervisor" })).code).toBe(
      "SUPERVISOR_EVENTS_IMPORT_UNREADABLE",
    );
    expect(cursors.store.marker).toBe(undefined);
  });
});

describe("a store outage", () => {
  it("is the typed refusal and never reads the retired file", async () => {
    const { port, ledger } = inMemorySupervisorEvents();
    const dir = home();
    retired({ dir, stream: `${supervisorEventLine({ event: listener() })}\n` });
    unwrap(await port.readTail({ home: dir, limit: 10 }));
    retired({ dir, stream: `${supervisorEventLine({ event: recipe() })}\n` });
    ledger.failNext({ code: "storeUnavailable" });
    expect(unwrapErr(await port.readAfter({ afterSeq: 0, home: dir, limit: 10 }))).toStrictEqual(
      SupervisorEventStoreErrors.storeUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON }),
    );
    expect(unwrap(await port.readAfter({ afterSeq: 0, home: dir, limit: 10 })).entries).toStrictEqual([
      { event: listener(), seq: 1 },
    ]);
  });

  it("is narrated by a publish, never thrown", async () => {
    const { port, ledger } = inMemorySupervisorEvents();
    ledger.failNext({ code: "storeUnavailable" });
    expect(await publishSupervisorEvent({ event: listener(), events: port, home: home() })).toBe(
      `the supervisor stream's store could not be opened: ${LEDGER_FAKE_OUTAGE_REASON}`,
    );
  });

  it("a publish that lands answers undefined", async () => {
    const { port } = inMemorySupervisorEvents();
    expect(await publishSupervisorEvent({ event: listener(), events: port, home: home() })).toBe(undefined);
  });
});

describe("named cursors", () => {
  it("records a position, then moves it by compare-and-set", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    expect(
      unwrap(await port.advanceCursor({ afterSeq: 3, expectedRevision: undefined, home: dir, name: "supervisor" })),
    ).toStrictEqual({ revision: 1 });
    expect(
      unwrap(await port.advanceCursor({ afterSeq: 5, expectedRevision: 1, home: dir, name: "supervisor" })),
    ).toStrictEqual({ revision: 2 });
    expect(unwrap(await port.readCursor({ home: dir, name: "supervisor" }))).toStrictEqual({
      afterSeq: 5,
      revision: 2,
    });
  });

  it("a conflict is returned once and never retried", async () => {
    const { port, cursors } = inMemorySupervisorEvents();
    const dir = home();
    unwrap(await port.advanceCursor({ afterSeq: 3, expectedRevision: undefined, home: dir, name: "supervisor" }));
    const writesBefore = cursors.store.writes;
    cursors.failNext({ code: "revisionConflict" });
    expect(
      unwrapErr(await port.advanceCursor({ afterSeq: 4, expectedRevision: 1, home: dir, name: "supervisor" })),
    ).toStrictEqual(SupervisorEventStoreErrors.cursorRevisionConflict({ name: "supervisor" }));
    expect(cursors.store.writes).toBe(writesBefore + 1);
    expect(unwrap(await port.readCursor({ home: dir, name: "supervisor" }))).toStrictEqual({
      afterSeq: 3,
      revision: 1,
    });
  });

  it("a first write that finds the name already recorded is a conflict, not an overwrite", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    unwrap(await port.advanceCursor({ afterSeq: 3, expectedRevision: undefined, home: dir, name: "supervisor" }));
    expect(
      unwrapErr(await port.advanceCursor({ afterSeq: 9, expectedRevision: undefined, home: dir, name: "supervisor" })),
    ).toStrictEqual(SupervisorEventStoreErrors.cursorRevisionConflict({ name: "supervisor" }));
  });

  it("refuses an unusable name before opening the store", async () => {
    const { port, ledger } = inMemorySupervisorEvents();
    expect(unwrapErr(await port.readCursor({ home: home(), name: "../etc/thing" }))).toStrictEqual(
      SupervisorEventStoreErrors.nameUnusable({ name: "../etc/thing" }),
    );
    expect(ledger.store.opened).toBe(0);
  });
});
