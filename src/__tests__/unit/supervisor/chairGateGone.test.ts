/**
 * A recovering chair: the supervisor-pin record still names the predecessor, and the predecessor is POSITIVELY gone.
 * The gate then judges the session running the verb in its place, with no pin binding asked — the pin is exactly
 * what has not moved yet — and the pass note names the gone chair. Every other caller shape still refuses, and
 * silence from cmux keeps its own stricter rule. Seams are plain fakes (`./chairGateFixtures.ts`), never mocks.
 */
import { describe, expect, it } from "vitest";

import { EXIT_ERROR, EXIT_OK } from "../../../cli/exitCodes.js";
import {
  type CallerChairReading,
  type ChairGateVerdict,
  type ChairRead,
  judgeChair as judgeChairAgainst,
} from "../../../supervisor/chairGate.js";
import { FABLE_CHAIR_REQUIREMENT } from "../../../supervisor/chairPolicy.js";
import { FILL_LANES } from "../plans/laneFixtures.js";
import { CMUX_SILENT, FABLE_CALLER, FABLE_WORKER, gate, OPUS_TAB } from "./chairGateFixtures.js";

/** The predecessor's app session, which the desktop app answered it no longer hosts. */
const GONE_APP: ChairRead = {
  cause: "gone-chair",
  chairLabel: "app:00000000-0000-4000-8000-00000000dead",
  kind: "unresolved",
  why: "the desktop app answered that it hosts no live session app:00000000-0000-4000-8000-00000000dead",
};

/** The predecessor's cmux workspace, which cmux's strict inventory no longer lists. */
const GONE_CMUX: ChairRead = {
  cause: "gone-chair",
  chairLabel: "workspace:177",
  kind: "unresolved",
  why: "cmux's strict inventory lists no workspace workspace:177",
};

/**
 * Judge under the Fable rule, as the rest of the chair-gate cases do.
 *
 * @returns the verdict
 */
function judgeChair(args: { read: ChairRead; caller?: CallerChairReading | undefined }): ChairGateVerdict {
  return judgeChairAgainst({ ...args, requirement: FABLE_CHAIR_REQUIREMENT });
}

describe("judgeChair — the pinned chair is gone", () => {
  it("passes an on-Fable caller as caller-only, naming the gone app chair", () => {
    expect(judgeChair({ caller: FABLE_CALLER, read: GONE_APP })).toStrictEqual({
      kind: "caller-only",
      note:
        "chair gate: pinned chair app:00000000-0000-4000-8000-00000000dead is gone (the desktop app answered that " +
        "it hosts no live session app:00000000-0000-4000-8000-00000000dead); judged the session running this verb " +
        "in its place — session a0000014-0000-4000-8000-000000000015: on claude-fable-5-1 as of " +
        "2026-09-15T21:04:22.000Z.",
    });
  });

  it("passes an on-Fable caller the pin record does not name: the record still names the gone predecessor", () => {
    const verdict = judgeChair({ caller: FABLE_WORKER, read: GONE_CMUX });

    expect(verdict.kind).toBe("caller-only");
    expect(verdict).toMatchObject({
      note:
        "chair gate: pinned chair workspace:177 is gone (cmux's strict inventory lists no workspace " +
        "workspace:177); judged the session running this verb in its place — session " +
        "9d1e0c55-0000-4000-8000-000000000001: on claude-fable-5-1 as of 2026-09-15T21:04:22.000Z.",
    });
  });

  it("refuses an off-Fable caller, naming it", () => {
    expect(
      judgeChair({ caller: { pin: { kind: "unrecorded" }, sessionId: "s1", verdict: OPUS_TAB }, read: GONE_APP }),
    ).toStrictEqual({
      detail:
        "the pinned chair app:00000000-0000-4000-8000-00000000dead is gone (the desktop app answered that it hosts " +
        "no live session app:00000000-0000-4000-8000-00000000dead), and this session, judged in its place, is not " +
        "on Fable",
      kind: "refused",
      lines: [
        "  this session s1: OFF FABLE — on claude-opus-4-8 as of 2026-09-15T20:58:32.701Z; a safeguard fallback " +
          "switched it from claude-fable-5-1 to claude-opus-4-8 at 2026-09-15T19:23:30.360Z (category cyber)",
      ],
    });
  });

  it("refuses a caller whose own transcript could not be read", () => {
    const verdict = judgeChair({
      caller: {
        pin: { kind: "unrecorded" },
        sessionId: "s9",
        verdict: { kind: "unreadable", why: "no transcript was found for this session" },
      },
      read: GONE_CMUX,
    });

    expect(verdict).toMatchObject({
      kind: "refused",
      lines: ["  this session s9: model UNREAD — no transcript was found for this session"],
    });
  });

  it("refuses with no Claude Code session to judge in the gone chair's place", () => {
    expect(judgeChair({ caller: undefined, read: GONE_CMUX })).toStrictEqual({
      detail:
        "the pinned chair workspace:177 is gone (cmux's strict inventory lists no workspace workspace:177), and no " +
        "Claude Code session is running this verb to judge in its place",
      kind: "refused",
      lines: [],
    });
  });

  it("keeps silence stricter than gone: a cmux timeout still refuses a caller the pin record does not name", () => {
    expect(judgeChair({ caller: FABLE_WORKER, read: CMUX_SILENT }).kind).toBe("refused");
  });
});

describe("gateChairThenRun — the pinned chair is gone", () => {
  it("reads the caller once, runs the verb, prints the note, and types nothing", async () => {
    const result = await gate({ caller: FABLE_WORKER, read: GONE_APP });

    expect(result.code).toBe(EXIT_OK);
    expect(result.callerReads).toBe(1);
    expect(result.ran).toStrictEqual([
      {
        argv: ["node", "slopweaver", "supervisor", "tick-record", "--draft", "d.json"],
        evidence: { chair: GONE_APP, kind: "read", lanes: FILL_LANES },
      },
    ]);
    expect(result.diagnostics[0]!).toContain(
      "supervisor tick-record: chair gate: pinned chair app:00000000-0000-4000-8000-00000000dead is gone",
    );
    expect(result.sends).toStrictEqual([]);
  });

  it("refuses an off-Fable caller and types no /model into a chair that is gone", async () => {
    const result = await gate({
      caller: { pin: { kind: "unrecorded" }, sessionId: "s1", verdict: OPUS_TAB },
      read: GONE_CMUX,
    });

    expect(result.code).toBe(EXIT_ERROR);
    expect(result.callerReads).toBe(1);
    expect(result.ran).toStrictEqual([]);
    expect(result.diagnostics.some((line) => line.includes("this session s1: OFF FABLE"))).toBe(true);
    expect(result.sends).toStrictEqual([]);
    expect(result.recorded).toStrictEqual([]);
  });
});
