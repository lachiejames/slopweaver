/**
 * Which chair hosts can take the supervisor pin: every pairing but an app-hosted Codex chair.
 */
import { describe, expect, it } from "vitest";

import { HARNESS_NAMES } from "../../../sessionHarness/harnessName.js";
import { chairHostCanTakePin } from "../../../supervisor/pinnableChairHost.js";

describe("chairHostCanTakePin", () => {
  it("refuses only the app-hosted Codex chair", () => {
    expect(HARNESS_NAMES.length).toBeGreaterThan(0);
    const matrix = HARNESS_NAMES.flatMap((harness) =>
      (["claude", "codex"] as const).map(
        (vendor) => `${harness}/${vendor} ${String(chairHostCanTakePin({ harness, vendor }))}`,
      ),
    );
    expect(matrix).toEqual(["cmux/claude true", "cmux/codex true", "app/claude true", "app/codex false"]);
  });
});
