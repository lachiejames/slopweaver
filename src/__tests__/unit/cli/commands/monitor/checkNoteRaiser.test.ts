/**
 * The note raiser `monitor check` hands the pass (`cli/commands/monitor/checkNoteRaiser.ts`): off macOS it reports the
 * platform fact as a success and draws nothing.
 */
import { describe, expect, it } from "vitest";

import { productionHandDeps } from "../../../../../cli/commands/hand/deps.js";
import { monitorNoteRaiser } from "../../../../../cli/commands/monitor/checkNoteRaiser.js";
import { unwrap } from "../../../../../lib/result.js";

describe("monitorNoteRaiser", () => {
  it("answers the platform fact as a success when this is not macOS", async () => {
    const raise = monitorNoteRaiser({ hand: { ...productionHandDeps(), platform: "linux" }, home: "/unused" });
    const raised = await raise({
      level: "ordinary",
      step: {
        id: "a-step",
        postedBy: "test",
        postedIso: "2026-11-03T07:00:00.000Z",
        unblocks: "nothing",
        what: "do the thing",
        witness: "hand done a-step",
      },
    });
    expect(raised.isOk()).toBe(true);
    expect(unwrap(raised)).toContain("linux");
  });
});
