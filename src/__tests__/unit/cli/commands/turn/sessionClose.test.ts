/**
 * `closeOutcomeFailure` — the line a turn-lane cleanup reports when the harness held a close rather than failing it:
 * nothing for a closed session, forced or not, and the hold's reason with whatever detail the harness gave.
 */
import { describe, expect, it } from "vitest";

import { closeOutcomeFailure } from "../../../../../cli/commands/turn/sessionClose.js";

describe("closeOutcomeFailure", () => {
  it("reports nothing for a session that closed, forced or not", () => {
    expect(closeOutcomeFailure({ outcome: { forced: false, kind: "closed" } })).toBe(undefined);
    expect(closeOutcomeFailure({ outcome: { forced: true, kind: "closed" } })).toBe(undefined);
  });

  it("names the hold's reason when the harness gave no detail", () => {
    expect(closeOutcomeFailure({ outcome: { kind: "held", reason: "busy" } })).toBe("the close was held (busy)");
  });

  it("carries the hold's detail after its reason", () => {
    expect(
      closeOutcomeFailure({
        outcome: {
          detail: "acme/repo#12 is open with nothing waking on its checks",
          kind: "held",
          reason: "open-pull-request",
        },
      }),
    ).toBe("the close was held (open-pull-request): acme/repo#12 is open with nothing waking on its checks");
  });
});
