/**
 * Effectful shell for `slopweaver github pr review-prepare`: read the exact title and body, the comments the write
 * posts, the comments already on the pull request, the images, the evidence and the change set, refuse a packet that already has its one review, build the packet a fresh reviewer reads
 * (`../../../outbound/github/descriptionReviewPacket.ts`) and print the Codex review, the visible Claude fallback and
 * the `review-record` that follow. It runs no model and writes nothing to GitHub; for `--number` it reads the pull
 * request's comments through the typed live reader.
 *
 * The shared edges and `review-record` live in `./prDescriptionReviewRun.ts`; the pure half in
 * `./prDescriptionReviewCore.ts`; what already stands on the pull request, and the refusals it decides, in
 * `./prDescriptionReviewPrepareStanding.ts`; what it reads from disk in `./prDescriptionReviewPrepareInputs.ts`.
 */
import { err, type Result } from "#lib/result.js";

import { treeDeltaLines } from "../../../outbound/github/descriptionChangeDigest.js";
import { manifestSha256Of } from "../../../outbound/github/descriptionReview.js";
import {
  type DescriptionReviewError,
  DescriptionReviewErrors,
} from "../../../outbound/github/descriptionReviewErrors.js";
import { evidenceBoundManifest } from "../../../outbound/github/descriptionReviewEvidenceDigest.js";
import {
  type DescriptionManifestReading,
  descriptionManifestFor,
} from "../../../outbound/github/descriptionReviewGate.js";
import { checkHeadBranchAtHead } from "../../../outbound/github/descriptionReviewHeadBranch.js";
import { movedUnchangedClaimFindings } from "../../../outbound/github/descriptionReviewMovedUnchanged.js";
import { type PacketContents, prepareDescriptionPacket } from "../../../outbound/github/descriptionReviewPacket.js";
import type {
  DescriptionReviewPreparation,
  EvidenceBoundManifest,
  ExistingPullRequestComment,
} from "../../../outbound/github/descriptionReviewTypes.js";
import { readUnrecordedReviewNotice } from "../../../outbound/github/descriptionReviewUnrecorded.js";
import { walkthroughPackingRefusal } from "../../../outbound/github/descriptionReviewWalkthrough.js";
import { EXIT_OK } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { priorReviewRecordingLines, recordConcludedBranchReviews } from "./prDescriptionReviewAutoRecord.js";
import {
  DIFF_HEADROOM_BYTES,
  descriptionReviewCommands,
  type GithubPrReviewPrepareArgs,
  parseGithubPrReviewPrepareArgs,
  preparedPacketLines,
  visibleSessionOf,
} from "./prDescriptionReviewCore.js";
import { type PrepareInputs, readPrepareInputs } from "./prDescriptionReviewPrepareInputs.js";
import { priorPullRequestState, refusalBeforePacket } from "./prDescriptionReviewPrepareStanding.js";
import { failDescriptionReviewVerb, type GithubPrDescriptionReviewDeps } from "./prDescriptionReviewRun.js";
import { GITHUB_PR_REVIEW_PREPARE_USAGE } from "./prDescriptionReviewUsage.js";

/** What a prepared packet hands the shell to print. */
interface PreparedPacket {
  /** What the store says about an earlier review of this description that was never recorded. */
  readonly notices: readonly string[];
  readonly diffBytes: number;
  readonly preparation: DescriptionReviewPreparation;
  readonly repoRoot: string;
}

/**
 * The manifest a write of these inputs would send, read over the checkout's change set and rules, once `--branch` is
 * known to be at the head commit that change set was read at: the branch the packet records decides which receipts a
 * unit carry reads, so a label naming another branch would carry from that branch's receipts.
 */
function manifestReadingFor({
  args,
  deps,
  existingComments,
  inputs,
}: {
  args: GithubPrReviewPrepareArgs;
  deps: GithubPrDescriptionReviewDeps;
  existingComments: readonly ExistingPullRequestComment[];
  inputs: PrepareInputs;
}): Result<DescriptionManifestReading, DescriptionReviewError> {
  const repoDir = typeof args.cwd === "string" ? args.cwd : deps.cwd;
  return descriptionManifestFor({
    description: {
      baseBranch: args.baseBranch,
      baseRef: args.baseRef,
      body: inputs.body,
      comments: inputs.comments,
      existingComments,
      headRef: args.headRef,
      images: inputs.images.map((one) => one.image),
      installedRulesRoot: deps.installedRulesRoot,
      repoDir,
      repository: args.repository,
      title: args.title,
    },
  }).andThen((reading) =>
    checkHeadBranchAtHead({ branch: args.branch, headSha: reading.change.headSha, repoDir }).map(() => reading),
  );
}

/**
 * Read the inputs, refuse a packet that is owed a walkthrough or already has its review, and commit the packet
 * repository.
 *
 * @returns the prepared packet, or the first reason it could not be built
 */
async function preparePacket({
  args,
  deps,
  home,
}: {
  args: GithubPrReviewPrepareArgs;
  deps: GithubPrDescriptionReviewDeps;
  home: string;
}): Promise<Result<PreparedPacket, DescriptionReviewError>> {
  const inputs = readPrepareInputs({ args, home });
  if (inputs.isErr()) {
    return err(inputs.error);
  }
  const { comments, evidence } = inputs.value;
  const packed = walkthroughPackingRefusal({ comments });
  if (packed !== undefined) {
    return err(packed);
  }
  const prior = await priorPullRequestState({ args, comments, deps, home });
  if (prior.isErr()) {
    return err(prior.error);
  }
  const existingComments = prior.value.comments;
  const reading = manifestReadingFor({ args, deps, existingComments, inputs: inputs.value });
  if (reading.isErr()) {
    return err(reading.error);
  }
  // A ♻️ claim the patch settles is settled here, before a reviewer is asked to find it.
  const falseMoves = movedUnchangedClaimFindings({ comments, patch: reading.value.patch.text });
  if (falseMoves.length > 0) {
    return err(DescriptionReviewErrors.movedUnchangedFalse({ findings: falseMoves }));
  }
  const manifest = evidenceBoundManifest({ evidence, writeManifest: reading.value.manifest });
  const refusal = refusalBeforePacket({
    comments,
    home,
    manifestSha256: manifestSha256Of({ manifest }),
    reading: reading.value,
    standing: prior.value.standing,
  });
  if (refusal !== undefined) {
    return err(refusal);
  }
  return commitPreparedPacket({
    args,
    deps,
    existingComments,
    home,
    inputs: inputs.value,
    manifest,
    reading: reading.value,
  });
}

/** The packet committed for inputs that passed every refusal, with what the store says about an unrecorded review. */
function commitPreparedPacket({
  args,
  deps,
  existingComments,
  home,
  inputs,
  manifest,
  reading,
}: {
  args: GithubPrReviewPrepareArgs;
  deps: GithubPrDescriptionReviewDeps;
  existingComments: readonly ExistingPullRequestComment[];
  home: string;
  inputs: PrepareInputs;
  manifest: EvidenceBoundManifest;
  reading: DescriptionManifestReading;
}): Result<PreparedPacket, DescriptionReviewError> {
  // Read before the packet is written, so the packet being prepared never counts as an unrecorded earlier review.
  const notices = readUnrecordedReviewNotice({ home, want: manifest });
  const contents = {
    attachUploadPermitted: deps.attachUploadStanding({ home }).kind === "permitted",
    body: inputs.body,
    comments: inputs.comments,
    evidence: inputs.evidence,
    existingComments,
    images: inputs.images,
    title: args.title,
  };
  return commitPacket({ contents, deps, headBranch: args.branch, home, manifest, reading }).map((packet) => ({
    ...packet,
    notices,
  }));
}

/** The packet repository committed over everything the review binds, the patch the manifest reading read included. */
function commitPacket({
  contents,
  deps,
  headBranch,
  home,
  manifest,
  reading,
}: {
  contents: Omit<PacketContents, "change" | "manifest" | "rules" | "rulesOrigin">;
  deps: GithubPrDescriptionReviewDeps;
  headBranch: string;
  home: string;
  manifest: EvidenceBoundManifest;
  reading: DescriptionManifestReading;
}): Result<Omit<PreparedPacket, "notices">, DescriptionReviewError> {
  const { change, patch, rules, rulesOrigin } = reading;
  return prepareDescriptionPacket({
    contents: {
      ...contents,
      change: { deltaLines: treeDeltaLines({ entries: change.entries }), patch: patch.text },
      manifest,
      rules,
      rulesOrigin,
    },
    createdAtIso: deps.nowIso(),
    headBranch,
    home,
    preparationId: deps.newId(),
    preparedBy: visibleSessionOf({ env: deps.env }),
  });
}

/**
 * Run `github pr review-prepare`.
 *
 * @param deps the injected edges
 * @param rest argv after `github pr review-prepare`
 * @returns the process exit code
 */
export async function runGithubPrReviewPrepare({
  deps,
  rest,
}: {
  deps: GithubPrDescriptionReviewDeps;
  rest: readonly string[];
}): Promise<number> {
  const usage = GITHUB_PR_REVIEW_PREPARE_USAGE;
  const parsed = parseGithubPrReviewPrepareArgs({ rest });
  if (parsed.isErr()) {
    return failDescriptionReviewVerb({ deps, error: parsed.error, usage });
  }
  const args = parsed.value;
  const home = resolveHome({ named: args.home });
  // Before the new packet, so the review it gets carries from every concluded pass on this branch, BROKEN included.
  const priorRecordings = await recordConcludedBranchReviews({
    deps,
    headBranch: args.branch,
    home,
    repository: args.repository,
  });
  const recordingLines = priorReviewRecordingLines({ outcomes: priorRecordings });
  const prepared = await preparePacket({ args, deps, home });
  if (prepared.isErr()) {
    for (const line of recordingLines) {
      deps.writeDiagnostic({ line });
    }
    return failDescriptionReviewVerb({ deps, error: prepared.error, usage });
  }
  const { diffBytes, notices, preparation, repoRoot } = prepared.value;
  const maxDiffBytes = diffBytes + DIFF_HEADROOM_BYTES;
  const commands = descriptionReviewCommands({ home, maxDiffBytes, preparation, repoRoot });
  if (args.json) {
    deps.out({ line: JSON.stringify({ commands, notices, preparation, priorRecordings, repoRoot }) });
    return EXIT_OK;
  }
  for (const line of [...recordingLines, ...notices, ...preparedPacketLines({ commands, preparation, repoRoot })]) {
    deps.out({ line });
  }
  return EXIT_OK;
}
