/*
 * The one Codex turn a context rollover may carry (`soleCodexTurnOf`, `site/lib/voiceActivityRows.ts`), replayed through
 * the orb's fold: a turn alone is carriable; a page tool, a second turn or a continuation beside it is work a successor
 * could not pick up.
 */
import { describe, expect, it } from "vitest";

import { type ActivityInput, foldActivity, NO_ACTIVITY, type VoiceActivity } from "../../lib/voiceActivity";
import { soleCodexTurnOf } from "../../lib/voiceActivityRows";

/** The fold after every input, each a second after the last. */
function play({ inputs }: { inputs: readonly ActivityInput[] }): VoiceActivity {
  return inputs.reduce<VoiceActivity>(
    (activity, input, index) => foldActivity({ activity, input, nowMs: (index + 1) * 1_000 }),
    NO_ACTIVITY,
  );
}

const STARTED: ActivityInput = { kind: "codex-turn", phase: "started", turnId: "t-1" };

describe("soleCodexTurnOf", () => {
  it("names a turn running alone, compacting or not", () => {
    const compacting: ActivityInput = {
      kind: "codex-turn",
      phase: "progress",
      step: { kind: "compacting" },
      turnId: "t-1",
    };
    expect([
      soleCodexTurnOf({ activity: play({ inputs: [STARTED] }) }),
      soleCodexTurnOf({ activity: play({ inputs: [STARTED, compacting] }) }),
    ]).toEqual(["t-1", "t-1"]);
  });

  it("names none beside a page tool, a second turn or a continuation, nor once the turn ended", () => {
    const second: ActivityInput = { kind: "codex-turn", phase: "started", turnId: "t-2" };
    const tool: ActivityInput = { callId: "c-1", kind: "tool-started", name: "read_screen" };
    const ended: ActivityInput = {
      failure: null,
      kind: "codex-turn",
      phase: "completed",
      status: "completed",
      turnId: "t-1",
    };
    expect([
      soleCodexTurnOf({ activity: NO_ACTIVITY }),
      soleCodexTurnOf({ activity: play({ inputs: [STARTED, second] }) }),
      soleCodexTurnOf({ activity: play({ inputs: [STARTED, tool] }) }),
      soleCodexTurnOf({ activity: play({ inputs: [STARTED, { kind: "continued" }] }) }),
      soleCodexTurnOf({ activity: play({ inputs: [STARTED, ended] }) }),
    ]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});
