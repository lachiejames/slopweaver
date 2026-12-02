/**
 * The exit code a finished `fleet resume` pass reads as — shared by the whole pass and the one-seat pass. Pure.
 */
import { describe, expect, it } from "vitest";

import type { FleetResumeResult } from "../../../../../cli/commands/fleet/resumePassState.js";
import { resumeExit } from "../../../../../cli/commands/fleet/resumePrint.js";
import { EXIT_DEFERRED, EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK } from "../../../../../cli/exitCodes.js";

/** A finished pass with one outcome and nothing else. */
function finished({ outcome }: { outcome: FleetResumeResult["outcome"] }): FleetResumeResult {
  return { attemptId: "attempt-1", lines: [], outcome, refusals: [] };
}

describe("resumeExit", () => {
  it("reads healthy as 0, a hand step as 3, deferred as 4 and failed as 1", () => {
    const outcomes = (["healthy", "hand-step", "deferred", "failed"] as const).map((outcome) =>
      resumeExit({ result: finished({ outcome }) }),
    );

    expect(outcomes).toEqual([EXIT_OK, EXIT_EXPECTED_EMPTY, EXIT_DEFERRED, EXIT_ERROR]);
    expect(outcomes).toEqual([0, 3, 4, 1]);
  });
});
