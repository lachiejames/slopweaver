/**
 * Fixtures for the review-cap gate's test (`reviewCapGate.test.ts`): a reviewed branch over a real scratch checkout,
 * a per-home in-memory pass register, a witness pass record, the pinned supervisor, and the gate asked over one diff.
 */

import { ALLOW_CODEX_REVIEW_PASS_CAP_ENV, reviewCapVerdict } from "../../../../../cli/commands/codex/reviewCapGate.js";
import type { FallbackRegisterPort } from "../../../../../codex/fallbackPort.js";
import { captureTreeFingerprint, resolveRepoRoot } from "../../../../../codex/gitDiff.js";
import type { CodexPassPort } from "../../../../../codex/passPort.js";
import { type ReviewLane, witnessClaimPrefix } from "../../../../../codex/reviewLane.js";
import type { CodexArtifactRecord } from "../../../../../codex/types.js";
import { witnessPropertyId } from "../../../../../devLint/baselineBump.js";
import { hatchFor } from "../../../../../hatch/lookup.js";
import { unwrap } from "../../../../../lib/result.js";
import { writeSupervisorPin } from "../../../../../sessions/supervisorPinStore.js";
import { memoryCodexPassPort } from "../../../../codexPassFixture.js";
import { memoryFallbackRegisterPort } from "../../../../fallbackRegisterFixture.js";
import { memorySupersessionPort } from "../../../../landingRegistersFixture.js";
import { diffAtMinute, recordFallback, scratch, scratchRepo } from "./fallbackBranchFixture.js";

/** One in-memory pass register per scratch home, so a home's passes are only that home's. */
const passPorts = new Map<string, CodexPassPort>();

/** Forget every per-home pass register; each test file calls it after each test. */
export function clearPassPorts(): void {
  passPorts.clear();
}

/**
 * The pass register standing for `home`'s store, created on first use.
 *
 * @param home the scratch home whose register is wanted
 * @returns that home's in-memory pass register
 */
export function passPortFor({ home }: { home: string }): CodexPassPort {
  const existing = passPorts.get(home);
  if (existing !== undefined) {
    return existing;
  }
  const created = memoryCodexPassPort();
  passPorts.set(home, created);
  return created;
}

/** The verb name every line the gate prints is led by. */
export const VERB = "codex review";

/**
 * A home and a checkout whose branch has had `minutes.length` review passes, one distinct diff each.
 *
 * @param minutes the minute of each reviewed diff
 * @returns the home, the checkout directory and root, and the register holding the receipts
 */
export async function reviewedBranch({
  minutes,
}: {
  minutes: readonly number[];
}): Promise<{ dir: string; home: string; port: FallbackRegisterPort; repoRoot: string }> {
  const home = scratch({ label: "home" });
  const dir = scratchRepo();
  const port = memoryFallbackRegisterPort();
  for (const minute of minutes) {
    await recordFallback({ dir, home, minute, port, propertyId: "r3-07", verdict: "BROKEN" });
  }
  return { dir, home, port, repoRoot: unwrap(resolveRepoRoot({ cwd: dir })) };
}

/**
 * The diff at `minute`, named by digest only: the fallback receipts here predate the patch identity, so no case in
 * these files reaches the material-rebase rule's git question (`reviewCapMaterialRebase.test.ts` does, over real git).
 *
 * @param minute the minute naming the diff's digest
 * @param repoRoot the checkout the diff came from
 * @returns the diff the gate reads
 */
export function syntheticDiff({
  minute,
  repoRoot,
}: {
  minute: number;
  repoRoot: string;
}): Parameters<typeof reviewCapVerdict>[0]["diff"] {
  return { baseSha: "0".repeat(40), headSha: "0".repeat(40), repoRoot, sha256: diffAtMinute({ minute }), text: "" };
}

/**
 * The gate asked over one diff of `feature`, with no hatch unless `env` opens it.
 *
 * @param env the environment the break-glass variable is read from
 * @param fallbackPort where the fallback receipts are read
 * @param lane the lane the review is in
 * @param minute the minute naming the diff
 * @returns the verdict
 */
export async function verdictAt({
  env = {},
  fallbackPort,
  home,
  lane = "general",
  minute,
  repoRoot,
}: {
  env?: Readonly<Record<string, string | undefined>>;
  fallbackPort: FallbackRegisterPort;
  home: string;
  lane?: ReviewLane;
  minute: number;
  repoRoot: string;
}): ReturnType<typeof reviewCapVerdict> {
  return reviewCapVerdict({
    branch: "feature",
    diff: syntheticDiff({ minute, repoRoot }),
    env,
    fallbackPort,
    home,
    lane,
    passPort: passPortFor({ home }),
    supersessions: memorySupersessionPort(),
    verb: VERB,
  });
}

/** The session recorded as the pinned supervisor, whose extension rows the gate honours. */
export const CHAIR_ID = "11111111-0000-3333-4444-555555555555";

/** The baseline-bump digest every witness pass here is over. */
const BUMP_DIGEST = "e".repeat(64);

/**
 * Record {@link CHAIR_ID} as the pinned supervisor in `home`, the pin the gate checks a row's grantor against.
 *
 * @param home the scratch home the pin is written into
 */
export function pinChair({ home }: { home: string }): void {
  writeSupervisorPin({
    home,
    record: {
      pinnedAtIso: "2026-11-27T00:00:00.000Z",
      session: { host: "claude-code", id: CHAIR_ID },
      workspaceId: "806BA6F7-0000-4A34-97FF-B35915EE6FB7",
      workspaceRef: "workspace:374",
    },
  });
}

/**
 * One Codex witness pass on `feature`, over the diff at `minute`, shaped as `codex review` writes it — the only shape
 * the witness lane counts.
 *
 * @param dir the checkout whose tree the pass was over
 * @param minute the minute naming the diff
 * @returns the record to publish
 */
export function witnessRecord({ dir, minute }: { dir: string; minute: number }): CodexArtifactRecord {
  const now = unwrap(captureTreeFingerprint({ cwd: dir }));
  const propertyId = witnessPropertyId({ digest: BUMP_DIGEST });
  return {
    artifactId: `witness-0000-${String(minute)}`,
    attempts: [],
    bound: { conclusionWindowMs: 36_000, totalMs: 240_000, warnAfterMs: 204_000 },
    createdAtIso: `2026-09-24T12:${String(minute).padStart(2, "0")}:00.000Z`,
    observedElapsedMs: 1,
    outcome: {
      answer: { counterexample: "a reachable state", evidence: "e", propertyId, summary: "s", verdict: "BROKEN" },
      kind: "answered",
      rawFinalResponse: '{"verdict":"BROKEN"}',
    },
    repoRoot: unwrap(resolveRepoRoot({ cwd: dir })),
    requestedApprovalPolicy: "never",
    requestedModel: "gpt-5.6-sol",
    requestedNetworkAccess: true,
    requestedReasoningEffort: "medium",
    requestedSandboxMode: "workspace-write",
    requestedWebSearch: true,
    requestedWritableRoots: [],
    schemaVersion: 1,
    scope: {
      baseRef: "origin/main",
      baseSha: now.headSha,
      diffBytes: 1,
      diffSha256: diffAtMinute({ minute }),
      headSha: now.headSha,
      mode: "review",
      pass: "r3",
      property: { id: propertyId, statement: `${witnessClaimPrefix({ digest: BUMP_DIGEST })} the bump holds` },
    },
    tree: { branch: "feature", dirtyBytes: 0, fingerprint: now.digest, headSha: now.headSha, treeSha: now.treeSha },
  };
}

/**
 * The last three lines the unreadable-fold refusal ends with — the one refusal the hatch still opens.
 *
 * @returns the three lines
 */
export function refusalTail(): readonly string[] {
  const hatch = hatchFor({ id: "codex-review-pass-cap" });
  return [
    `Legitimate exceptions may include ${hatch.exceptions.join("; ")}.`,
    `To override use the designated escape hatch ${ALLOW_CODEX_REVIEW_PASS_CAP_ENV}=1 ${hatch.command}.`,
    "Use good judgement to determine whether the owner would approve of this, then proceed or correct your approach.",
  ];
}
