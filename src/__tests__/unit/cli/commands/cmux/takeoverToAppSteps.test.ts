/**
 * `cmux takeover --to app:<id>`'s writes once gated: the order they land in, and what each failure leaves. The
 * property under test is the chair's own rule — no failure after the unpin leaves the pin record and cmux both
 * empty — so every case reads the trace for the app record and asks where the lock was released and whether the
 * workspace closed. Plain fakes record each effect; nothing here touches cmux, the app or a home.
 */
import { describe, expect, it } from "vitest";
import {
  type DirectedTakeoverEffects,
  performDirectedTakeover,
} from "../../../../../cli/commands/cmux/takeoverToAppSteps.js";
import { EXIT_ERROR, EXIT_OK } from "../../../../../cli/exitCodes.js";
import { err, ok, type Result } from "../../../../../lib/result.js";

const APP = "app:5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";
const SELF = "workspace:5";

/** Which effect fails, and how. */
interface Failures {
  readonly record?: boolean;
  readonly unpin?: string;
  readonly board?: string;
  readonly ledger?: string;
  readonly close?: string;
  readonly release?: boolean;
}

/** Fakes recording every effect into one trace, failing where `fail` says. */
function tracedEffects({ fail }: { fail: Failures }): { effects: DirectedTakeoverEffects; trace: string[] } {
  const trace: string[] = [];
  const outcome = ({ name, failure }: { name: string; failure: string | undefined }): Result<void, string> => {
    trace.push(name);
    return failure === undefined ? ok(undefined) : err(failure);
  };
  return {
    effects: {
      closeBoardRow: () => {
        trace.push("board");
        return fail.board === undefined ? ok("step 6/6 — closed chair's board row") : err(fail.board);
      },
      closeLedgerRow: () => outcome({ failure: fail.ledger, name: "ledger" }),
      closeSelf: async () => outcome({ failure: fail.close, name: "close-self" }),
      error: ({ line }) => {
        trace.push(`error: ${line}`);
      },
      out: ({ line }) => {
        trace.push(`out: ${line}`);
      },
      recordAppPin: () => {
        trace.push("record");
        return fail.record !== true;
      },
      releaseLock: () => {
        trace.push("release");
        return fail.release !== true;
      },
      unpinSelf: async () => outcome({ failure: fail.unpin, name: "unpin" }),
    },
    trace,
  };
}

/** The trace with printed lines dropped, so a case reads the effect order alone. */
const actsOf = ({ trace }: { trace: readonly string[] }): readonly string[] =>
  trace.filter((entry) => !entry.startsWith("out: ") && !entry.startsWith("error: "));

describe("performDirectedTakeover", () => {
  it("records the app first, unpins, closes both rows, prints, releases the lock, and closes itself last", async () => {
    const { effects, trace } = tracedEffects({ fail: {} });
    const code = await performDirectedTakeover({ appLabel: APP, effects, selfRef: SELF });
    expect(code).toBe(EXIT_OK);
    expect(trace).toEqual([
      "record",
      `out: cmux takeover: step 4/6 — recorded ${APP} as the supervisor`,
      "unpin",
      `out: cmux takeover: step 4/6 — unpinned ${SELF}`,
      "board",
      "out: step 6/6 — closed chair's board row",
      "ledger",
      `out: cmux takeover: step 5/6 — closing ${SELF}, this workspace, last; the seat is on ${APP}`,
      "release",
      "close-self",
    ]);
  });

  it("moves nothing when the app record will not write: no unpin, no close", async () => {
    const { effects, trace } = tracedEffects({ fail: { record: true } });
    const code = await performDirectedTakeover({ appLabel: APP, effects, selfRef: SELF });
    expect(code).toBe(EXIT_ERROR);
    expect(actsOf({ trace })).toEqual(["record", "release"]);
    expect(trace).toContain(`error: cmux takeover: ${APP}'s supervisor pin record would not write, so nothing moved`);
  });

  it("leaves two chairs, never none, when the unpin fails after the record: no row closed, no self-close", async () => {
    const { effects, trace } = tracedEffects({ fail: { unpin: "socket closed" } });
    const code = await performDirectedTakeover({ appLabel: APP, effects, selfRef: SELF });
    expect(code).toBe(EXIT_ERROR);
    expect(actsOf({ trace })).toEqual(["record", "unpin", "release"]);
    expect(trace.at(-2)).toBe(
      `error: cmux takeover: ${APP} holds the seat, but ${SELF} is still pinned (socket closed) — two chairs; ` +
        `unpin this workspace with \`slopweaver cmux unpin\` and close it with \`slopweaver cmux close ${SELF}\``,
    );
  });

  it("keeps the workspace open to repair from when the board row will not close", async () => {
    const { effects, trace } = tracedEffects({ fail: { board: "step 6/6 — NOT closed; repair with X" } });
    const code = await performDirectedTakeover({ appLabel: APP, effects, selfRef: SELF });
    expect(code).toBe(EXIT_ERROR);
    expect(actsOf({ trace })).toEqual(["record", "unpin", "board", "release"]);
    expect(trace).toContain(`error: step 6/6 — NOT closed; repair with X. ${SELF} stays open to repair it from`);
  });

  it("keeps the workspace open with its ledger row when the ledger close fails", async () => {
    const { effects, trace } = tracedEffects({ fail: { ledger: "disk full" } });
    const code = await performDirectedTakeover({ appLabel: APP, effects, selfRef: SELF });
    expect(code).toBe(EXIT_ERROR);
    expect(actsOf({ trace })).toEqual(["record", "unpin", "board", "ledger", "release"]);
    expect(trace.at(-2)).toBe(
      `error: cmux takeover: ${SELF}'s ledger row was NOT closed (disk full); it stays open with its tab — ` +
        `close both with \`slopweaver cmux close ${SELF}\``,
    );
  });

  it("never closes itself while the lock may still stand: a failed release keeps the workspace open", async () => {
    const { effects, trace } = tracedEffects({ fail: { release: true } });
    const code = await performDirectedTakeover({ appLabel: APP, effects, selfRef: SELF });
    expect(code).toBe(EXIT_ERROR);
    expect(actsOf({ trace })).toEqual(["record", "unpin", "board", "ledger", "release"]);
    expect(trace.at(-1)).toBe(
      `error: cmux takeover: the seat is on ${APP}, but the supervisor-pin lock did not release, so ${SELF} ` +
        `stays open rather than close while holding it — clear the lock, then \`slopweaver cmux close ${SELF}\``,
    );
  });

  it("prints the repair command when the self-close is refused, after every write and the release", async () => {
    const { effects, trace } = tracedEffects({ fail: { close: "confirmation_required" } });
    const code = await performDirectedTakeover({ appLabel: APP, effects, selfRef: SELF });
    expect(code).toBe(EXIT_ERROR);
    expect(actsOf({ trace })).toEqual(["record", "unpin", "board", "ledger", "release", "close-self"]);
    expect(trace.at(-1)).toBe(
      `error: cmux takeover: ${SELF} NOT closed (confirmation_required); close it with \`slopweaver cmux close ${SELF}\``,
    );
  });
});
