import { describe, expect, it } from "vitest";

import { requestGround } from "../../../../../cli/commands/codex/fallbackReviewGround.js";
import { EXIT_ERROR, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import type { FallbackCapEvidence } from "../../../../../codex/fallbackReview.js";
import type { ReviewDiff } from "../../../../../codex/gitDiff.js";
import {
  CODEX_UNREGISTERED_REVIEW_MODE,
  type CodexProviderUnregisteredEvidence,
} from "../../../../../codex/providerUnregistered.js";
import type { CodexPassTree } from "../../../../../codex/types.js";
import { memoryCodexPassPort, unavailableCodexPassPort } from "../../../../codexPassFixture.js";

const CAP: FallbackCapEvidence = {
  blockedBy: "spend cap",
  limitId: null,
  observedAtIso: "2026-09-23T06:00:00.000Z",
  reachedType: null,
};
const UNREGISTERED: CodexProviderUnregisteredEvidence = {
  kind: "codex-provider-unregistered",
  observedAtIso: "2026-11-04T21:00:00.000Z",
  why: "the adopted plan register carries no Codex plan",
};
const DIFF: ReviewDiff = {
  baseSha: "b".repeat(40),
  bytes: 120,
  headSha: "a".repeat(40),
  repoRoot: "/w/repo",
  sha256: "d".repeat(64),
  text: "diff",
};
const TREE: CodexPassTree = { branch: "feature", dirtyBytes: 0, fingerprint: "fp-1", headSha: "a".repeat(40) };
const ARGS = { pass: "r3" as const, property: { id: "r3-01", statement: "a claim" } };
/** The memory ports never touch disk, so the home is a label. */
const HOME = "/h/slopweaver";

describe("requestGround", () => {
  it("stands on the cap prepare already read when no --after-refusal was given", async () => {
    expect(
      await requestGround({
        afterRefusal: undefined,
        args: ARGS,
        diff: DIFF,
        fleetGround: { evidence: CAP, kind: "cap" },
        home: HOME,
        passPort: memoryCodexPassPort(),
        tree: TREE,
      }),
    ).toEqual({ capEvidence: CAP });
  });

  it("stands on the unregistered ground under its own mode, carrying no cap evidence", async () => {
    expect(
      await requestGround({
        afterRefusal: undefined,
        args: ARGS,
        diff: DIFF,
        fleetGround: { evidence: UNREGISTERED, kind: "unregistered" },
        home: HOME,
        passPort: memoryCodexPassPort(),
        tree: TREE,
      }),
    ).toEqual({ ground: UNREGISTERED, mode: CODEX_UNREGISTERED_REVIEW_MODE });
  });

  it("refuses as a usage error an --after-refusal naming no stored pass record", async () => {
    expect(
      await requestGround({
        afterRefusal: "no-such-pass",
        args: ARGS,
        diff: DIFF,
        fleetGround: undefined,
        home: HOME,
        passPort: memoryCodexPassPort(),
        tree: TREE,
      }),
    ).toBe(EXIT_USAGE);
  });

  it("refuses as an error, not a usage mistake, an --after-refusal read while the store is down", async () => {
    expect(
      await requestGround({
        afterRefusal: "any-pass",
        args: ARGS,
        diff: DIFF,
        fleetGround: undefined,
        home: HOME,
        passPort: unavailableCodexPassPort(),
        tree: TREE,
      }),
    ).toBe(EXIT_ERROR);
  });
});
