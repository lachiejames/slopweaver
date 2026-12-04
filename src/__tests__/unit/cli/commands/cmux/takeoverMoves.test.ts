/**
 * `cmux takeover`'s steps 4–6 over plain fake effects (`runTakeoverMoves`), one row per failure point. The property
 * under test is the seat's one invariant: the record is the seat, and after EVERY effect — whichever one fails, and
 * on the run where none does — it names exactly the predecessor or exactly the successor, never nobody and never a
 * third session. The fake keeps that record in memory, and the journal stamps which session it names after each
 * effect, so the exact journal a row asserts is also the record's whole history across every prefix of the run.
 */
import { describe, expect, it } from "vitest";

import { runTakeoverMoves, type TakeoverMoveEffects } from "../../../../../cli/commands/cmux/takeoverSteps.js";
import { EXIT_ERROR, EXIT_OK } from "../../../../../cli/exitCodes.js";
import { SUPERVISOR_WORKSPACE_TITLE } from "../../../../../cmux/supervisorWorkspace.js";
import { err, ok, type Result } from "../../../../../lib/result.js";

/** An effect the fake can be told to fail. */
type FailingEffect = "seatFlag" | "unseatFlag" | "writeRecord" | "releasePredecessorFlag" | "closePredecessor";

/** What each failing effect says, so every line a row asserts is spelled once here. */
const WHY = {
  closePredecessor: "the predecessor would not close",
  releasePredecessorFlag: "cmux refused to unpin the predecessor",
  seatFlag: "cmux refused to pin this workspace",
  unseatFlag: "cmux refused to unpin this workspace",
  writeRecord: "the disk is full",
} as const satisfies Record<FailingEffect, string>;

const CMUX_PREDECESSOR = "workspace:1";
const CMUX_SUCCESSOR = "workspace:2";
const APP_PREDECESSOR = "app:5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";
const APP_SUCCESSOR = "app:5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f61";

/**
 * Fake effects over an in-memory record that starts naming `predecessor`. Each effect journals its name and the
 * session the record names once it has run; `writeRecord` is the only effect that changes the record, atomically,
 * and only when it succeeds.
 *
 * @param fail the effects that fail on this run
 * @param cmuxSuccessor whether the successor is a cmux workspace, which has a pin and title to seat
 * @param cmuxPredecessor whether the predecessor is a live cmux workspace, which has a pin to release
 * @returns the effects, the journal they write, and the record's history, one entry per effect
 */
function journalledEffects({
  fail,
  cmuxSuccessor,
  cmuxPredecessor,
  predecessor,
  successor,
}: {
  fail: readonly FailingEffect[];
  cmuxSuccessor: boolean;
  cmuxPredecessor: boolean;
  predecessor: string;
  successor: string;
}): { effects: TakeoverMoveEffects; journal: string[]; history: string[] } {
  const journal: string[] = [];
  const history: string[] = [];
  const record = { names: predecessor };
  const ran = ({ effect }: { effect: string }): void => {
    history.push(record.names);
    journal.push(`${effect} [record: ${record.names}]`);
  };
  const outcome = ({ effect }: { effect: FailingEffect }): Result<void, string> =>
    fail.includes(effect) ? err(WHY[effect]) : ok(undefined);
  const flagEffect =
    ({ effect }: { effect: FailingEffect }) =>
    async (): Promise<Result<void, string>> => {
      const result = outcome({ effect });
      ran({ effect });
      return result;
    };
  return {
    effects: {
      closeBoardRow: () => {
        ran({ effect: "closeBoardRow" });
      },
      closePredecessor: async () => {
        ran({ effect: "closePredecessor" });
        return !fail.includes("closePredecessor");
      },
      error: ({ line }) => {
        journal.push(`error: ${line}`);
      },
      out: ({ line }) => {
        journal.push(`out: ${line}`);
      },
      releasePredecessorFlag: cmuxPredecessor ? flagEffect({ effect: "releasePredecessorFlag" }) : undefined,
      seatFlag: cmuxSuccessor ? flagEffect({ effect: "seatFlag" }) : undefined,
      unseatFlag: flagEffect({ effect: "unseatFlag" }),
      writeRecord: () => {
        const result = outcome({ effect: "writeRecord" });
        if (result.isOk()) {
          record.names = successor;
        }
        ran({ effect: "writeRecord" });
        return result;
      },
    },
    history,
    journal,
  };
}

const PINNED = `out: cmux takeover: step 4/6 — pinned and titled this session (${SUPERVISOR_WORKSPACE_TITLE})`;
const RECORDED_CMUX = `out: cmux takeover: step 4/6 — recorded ${CMUX_SUCCESSOR} as the supervisor`;
const RECORDED_APP = `out: cmux takeover: step 4/6 — recorded ${APP_SUCCESSOR} as the supervisor`;
const UNPINNED = `out: cmux takeover: step 4/6 — unpinned ${CMUX_PREDECESSOR}`;
const LEGACY_PREDECESSOR =
  `error: cmux takeover: the record names ${CMUX_SUCCESSOR}, but unpinning ${CMUX_PREDECESSOR} failed ` +
  `(${WHY.releasePredecessorFlag}), so ${CMUX_PREDECESSOR} is a legacy predecessor workspace still running with a ` +
  `stale pin that names nobody — unpin it with \`slopweaver cmux unpin --workspace ${CMUX_PREDECESSOR}\``;

/** One run of steps 4–6: the hosts, what fails, and everything the run must leave. */
interface MovesRow {
  readonly name: string;
  readonly cmuxSuccessor: boolean;
  readonly cmuxPredecessor: boolean;
  readonly predecessor: string;
  readonly successor: string;
  readonly fail: readonly FailingEffect[];
  readonly code: number;
  readonly finalRecord: string;
  readonly journal: readonly string[];
}

const CMUX_TO_CMUX = {
  cmuxPredecessor: true,
  cmuxSuccessor: true,
  predecessor: CMUX_PREDECESSOR,
  successor: CMUX_SUCCESSOR,
} as const;
const APP_TO_APP = {
  cmuxPredecessor: false,
  cmuxSuccessor: false,
  predecessor: APP_PREDECESSOR,
  successor: APP_SUCCESSOR,
} as const;

const ROWS: readonly MovesRow[] = [
  {
    ...CMUX_TO_CMUX,
    code: EXIT_OK,
    fail: [],
    finalRecord: CMUX_SUCCESSOR,
    journal: [
      `seatFlag [record: ${CMUX_PREDECESSOR}]`,
      PINNED,
      `writeRecord [record: ${CMUX_SUCCESSOR}]`,
      RECORDED_CMUX,
      `releasePredecessorFlag [record: ${CMUX_SUCCESSOR}]`,
      UNPINNED,
      `closePredecessor [record: ${CMUX_SUCCESSOR}]`,
      `closeBoardRow [record: ${CMUX_SUCCESSOR}]`,
    ],
    name: "cmux to cmux, every effect succeeds: the record moves to the successor at the one write",
  },
  {
    ...CMUX_TO_CMUX,
    code: EXIT_ERROR,
    fail: ["seatFlag"],
    finalRecord: CMUX_PREDECESSOR,
    journal: [
      `seatFlag [record: ${CMUX_PREDECESSOR}]`,
      `error: cmux takeover: ${WHY.seatFlag} — nothing recorded; the record still names ${CMUX_PREDECESSOR}`,
    ],
    name: "cmux to cmux, the successor's pin fails: nothing else runs, the record still names the predecessor",
  },
  {
    ...CMUX_TO_CMUX,
    code: EXIT_ERROR,
    fail: ["writeRecord"],
    finalRecord: CMUX_PREDECESSOR,
    journal: [
      `seatFlag [record: ${CMUX_PREDECESSOR}]`,
      PINNED,
      `writeRecord [record: ${CMUX_PREDECESSOR}]`,
      `unseatFlag [record: ${CMUX_PREDECESSOR}]`,
      `error: cmux takeover: the supervisor pin record would not write (${WHY.writeRecord}); this workspace's pin was taken back down, and the record still ` +
        `names ${CMUX_PREDECESSOR}, which keeps the seat`,
    ],
    name: "cmux to cmux, the record write fails: the successor is unseated and the record still names the predecessor",
  },
  {
    ...CMUX_TO_CMUX,
    code: EXIT_ERROR,
    fail: ["writeRecord", "unseatFlag"],
    finalRecord: CMUX_PREDECESSOR,
    journal: [
      `seatFlag [record: ${CMUX_PREDECESSOR}]`,
      PINNED,
      `writeRecord [record: ${CMUX_PREDECESSOR}]`,
      `unseatFlag [record: ${CMUX_PREDECESSOR}]`,
      `error: cmux takeover: the supervisor pin record would not write (${WHY.writeRecord}); the record still names ${CMUX_PREDECESSOR}, which keeps the seat, ` +
        `and taking this workspace's pin back down failed too (${WHY.unseatFlag}), so that pin is stale and names ` +
        "nobody — clear it with `slopweaver cmux unpin`",
    ],
    name: "cmux to cmux, the record write and the unseat both fail: a stale pin named, the predecessor still recorded",
  },
  {
    ...CMUX_TO_CMUX,
    code: EXIT_ERROR,
    fail: ["releasePredecessorFlag"],
    finalRecord: CMUX_SUCCESSOR,
    journal: [
      `seatFlag [record: ${CMUX_PREDECESSOR}]`,
      PINNED,
      `writeRecord [record: ${CMUX_SUCCESSOR}]`,
      RECORDED_CMUX,
      `releasePredecessorFlag [record: ${CMUX_SUCCESSOR}]`,
      LEGACY_PREDECESSOR,
      `closePredecessor [record: ${CMUX_SUCCESSOR}]`,
      `closeBoardRow [record: ${CMUX_SUCCESSOR}]`,
    ],
    name: "cmux to cmux, the predecessor's unpin fails: a legacy predecessor named, the run continues, not OK",
  },
  {
    ...CMUX_TO_CMUX,
    code: EXIT_ERROR,
    fail: ["closePredecessor"],
    finalRecord: CMUX_SUCCESSOR,
    journal: [
      `seatFlag [record: ${CMUX_PREDECESSOR}]`,
      PINNED,
      `writeRecord [record: ${CMUX_SUCCESSOR}]`,
      RECORDED_CMUX,
      `releasePredecessorFlag [record: ${CMUX_SUCCESSOR}]`,
      UNPINNED,
      `closePredecessor [record: ${CMUX_SUCCESSOR}]`,
      `closeBoardRow [record: ${CMUX_SUCCESSOR}]`,
    ],
    name: "cmux to cmux, the predecessor will not close: its board row still closes, not OK",
  },
  {
    ...APP_TO_APP,
    code: EXIT_OK,
    fail: [],
    finalRecord: APP_SUCCESSOR,
    journal: [
      `writeRecord [record: ${APP_SUCCESSOR}]`,
      RECORDED_APP,
      `closePredecessor [record: ${APP_SUCCESSOR}]`,
      `closeBoardRow [record: ${APP_SUCCESSOR}]`,
    ],
    name: "app to app, every effect succeeds: no flag is seated or released",
  },
  {
    ...APP_TO_APP,
    code: EXIT_ERROR,
    fail: ["writeRecord"],
    finalRecord: APP_PREDECESSOR,
    journal: [
      `writeRecord [record: ${APP_PREDECESSOR}]`,
      `error: cmux takeover: the supervisor pin record would not write (${WHY.writeRecord}); the record still names ${APP_PREDECESSOR}, which keeps the seat`,
    ],
    name: "app to app, the record write fails: no flag to take down, the record still names the predecessor",
  },
  {
    ...APP_TO_APP,
    code: EXIT_ERROR,
    fail: ["closePredecessor"],
    finalRecord: APP_SUCCESSOR,
    journal: [
      `writeRecord [record: ${APP_SUCCESSOR}]`,
      RECORDED_APP,
      `closePredecessor [record: ${APP_SUCCESSOR}]`,
      `closeBoardRow [record: ${APP_SUCCESSOR}]`,
    ],
    name: "app to app, the predecessor will not close: its board row still closes, not OK",
  },
];

describe("runTakeoverMoves: the record names the predecessor or the successor after every effect", () => {
  it("covers a failure at every effect the cmux pairing takes, and the run where none fails", () => {
    expect(ROWS.length).toBeGreaterThan(0);
    const failed = new Set(ROWS.flatMap((row) => row.fail));
    expect([...failed].toSorted()).toEqual([
      "closePredecessor",
      "releasePredecessorFlag",
      "seatFlag",
      "unseatFlag",
      "writeRecord",
    ]);
    expect(ROWS.filter((row) => row.fail.length === 0).length).toBe(2);
  });

  it.each(ROWS)("$name", async (row) => {
    const { effects, journal, history } = journalledEffects(row);
    const code = await runTakeoverMoves({ effects, predecessor: row.predecessor, successor: row.successor });
    expect(code).toBe(row.code);
    expect(journal).toEqual(row.journal);
    expect(history.length).toBeGreaterThan(0);
    expect(history.filter((names) => names !== row.predecessor && names !== row.successor)).toEqual([]);
    expect(history.at(-1)).toBe(row.finalRecord);
  });
});
