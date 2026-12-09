/**
 * `codex review`'s spending half refuses a description property whose evidence ledger has no units file before it
 * claims an attempt or asks for any client: the seam below records every destination it is asked for.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { parseCodexReviewOptions } from "../../../../../cli/commands/codex/core.js";
import type { CodexDeps } from "../../../../../cli/commands/codex/passDeps.js";
import { ledgeredReviewFanOut } from "../../../../../cli/commands/codex/reviewFanOut.js";
import { EXIT_ERROR } from "../../../../../cli/exitCodes.js";
import type { CodexDestination } from "../../../../../codex/destinations.js";
import type { ReviewPassProfile } from "../../../../../codex/profiles.js";
import type { DeadlineRuntime } from "../../../../../codex/runPass.js";
import { err, unwrap } from "../../../../../lib/result.js";
import { DESCRIPTION_REVIEW_PROPERTY } from "../../../../../outbound/github/descriptionReviewTypes.js";
import { memoryCodexPassPort, memoryReviewAttemptPort } from "../../../../codexPassFixture.js";
import { testReservationPort } from "../../../../codexPassReservationFixture.js";
import { memoryFallbackRegisterPort } from "../../../../fallbackRegisterFixture.js";
import { memorySupersessionPort } from "../../../../landingRegistersFixture.js";

const RUNTIME: DeadlineRuntime = {
  nowIso: () => "2026-11-29T06:00:00.000Z",
  nowMs: () => 0,
  schedule: () => ({ cancel: () => {} }),
};

const PROFILE: ReviewPassProfile = {
  id: "r1",
  mode: "review",
  purpose: "Confirm one property.",
  title: "R1",
  toolPolicy: "diff-first-repo-and-web-allowed",
};

let home: string | undefined;
afterEach(() => {
  rmSync(home!, { force: true, recursive: true });
});

/**
 * Dependencies whose client seam only records that it was asked.
 *
 * @param asked where each requested destination is pushed
 * @returns the dependencies
 */
function recordingDeps({ asked }: { asked: CodexDestination[] }): CodexDeps {
  return {
    attemptPort: memoryReviewAttemptPort(),
    clientFor: ({ destination }) => {
      asked.push(destination);
      return err("a Codex thread launch blocked because the test never runs a pass");
    },
    fallbackPort: memoryFallbackRegisterPort(),
    passPort: memoryCodexPassPort(),
    reservationPort: testReservationPort(),
    runtime: RUNTIME,
    supersessions: memorySupersessionPort(),
  };
}

describe("ledgeredReviewFanOut", () => {
  it("refuses a description property with no units file before any client is asked", async () => {
    home = mkdtempSync(join(tmpdir(), "codex-fanout-"));
    const asked: CodexDestination[] = [];
    const options = unwrap(
      parseCodexReviewOptions({
        rest: [
          "--pass",
          "r1",
          "--base",
          "main",
          "--bound-seconds",
          "240",
          "--max-diff-bytes",
          "1000",
          "--property-id",
          "description-review",
          "--property",
          DESCRIPTION_REVIEW_PROPERTY,
        ],
      }),
    );
    const outcome = await ledgeredReviewFanOut({
      inputs: {
        bound: { conclusionWindowMs: 36_000, totalMs: 240_000, warnAfterMs: 204_000 },
        deps: recordingDeps({ asked }),
        home,
        options,
        profile: PROFILE,
        properties: [{ id: "description-review", statement: DESCRIPTION_REVIEW_PROPERTY }],
        scoped: {
          diff: {
            baseSha: "a".repeat(40),
            bytes: 4,
            headSha: "b".repeat(40),
            repoRoot: home,
            sha256: "c".repeat(64),
            text: "diff",
          },
          tree: undefined,
        },
      },
    });
    expect(outcome).toBe(EXIT_ERROR);
    expect(asked).toEqual([]);
  });
});
