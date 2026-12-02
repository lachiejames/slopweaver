/**
 * Effectful shell for `slopweaver github pr review-prepare`: read the exact title and body, the comments the write
 * posts, the comments already on the pull request, the images, the evidence and the change set, refuse a packet that already has its one review, build the packet a fresh reviewer reads
 * (`../../../outbound/github/descriptionReviewPacket.ts`) and print the Codex review, the visible Claude fallback and
 * the `review-record` that follow. It runs no model and writes nothing to GitHub; for `--number` it reads the pull
 * request's comments through the typed live reader.
 *
 * The shared edges and `review-record` live in `./prDescriptionReviewRun.ts`; the pure half in
 * `./prDescriptionReviewCore.ts`; what already stands on the pull request, and the refusals it decides, in
 * `./prDescriptionReviewPrepareStanding.ts`.
 */
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { err, ok, type Result } from "#lib/result.js";

import { treeDeltaLines } from "../../../outbound/github/descriptionChangeDigest.js";
import { findingPacketEvidence } from "../../../outbound/github/descriptionFindingEvidence.js";
import { manifestSha256Of } from "../../../outbound/github/descriptionReview.js";
import { descriptionReviewBodyInput } from "../../../outbound/github/descriptionReviewBodyInput.js";
import {
  type DescriptionReviewError,
  DescriptionReviewErrors,
} from "../../../outbound/github/descriptionReviewErrors.js";
import { evidenceBoundManifest } from "../../../outbound/github/descriptionReviewEvidenceDigest.js";
import {
  type DescriptionManifestReading,
  descriptionManifestFor,
} from "../../../outbound/github/descriptionReviewGate.js";
import { movedUnchangedClaimFindings } from "../../../outbound/github/descriptionReviewMovedUnchanged.js";
import {
  type PacketContents,
  type PacketEvidence,
  type PacketImage,
  prepareDescriptionPacket,
} from "../../../outbound/github/descriptionReviewPacket.js";
import type {
  DescriptionReviewComment,
  DescriptionReviewPreparation,
  EvidenceBoundManifest,
  ExistingPullRequestComment,
} from "../../../outbound/github/descriptionReviewTypes.js";
import { readUnrecordedReviewNotice } from "../../../outbound/github/descriptionReviewUnrecorded.js";
import { walkthroughPackingRefusal } from "../../../outbound/github/descriptionReviewWalkthrough.js";
import { EXIT_OK } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { readFindingBoard } from "./findingRulingGate.js";
import {
  type DescriptionImageInput,
  DIFF_HEADROOM_BYTES,
  descriptionReviewCommands,
  type GithubPrReviewPrepareArgs,
  parseGithubPrReviewPrepareArgs,
  preparedPacketLines,
  visibleSessionOf,
} from "./prDescriptionReviewCore.js";
import { parseDescriptionComments, parseDescriptionImages } from "./prDescriptionReviewFiles.js";
import { priorPullRequestState, refusalBeforePacket } from "./prDescriptionReviewPrepareStanding.js";
import { failDescriptionReviewVerb, type GithubPrDescriptionReviewDeps } from "./prDescriptionReviewRun.js";
import { GITHUB_PR_REVIEW_PREPARE_USAGE } from "./prDescriptionReviewUsage.js";

/** Read one file as UTF-8 text, or name it. */
function readText({ path }: { path: string }): Result<string, DescriptionReviewError> {
  try {
    return ok(readFileSync(path, "utf8"));
  } catch (error: unknown) {
    return err(DescriptionReviewErrors.inputUnreadable({ detail: errorMessage({ error }), path }));
  }
}

/** Read every image entry's bytes, or the first file that could not be read. */
function readImages({
  inputs,
}: {
  inputs: readonly DescriptionImageInput[];
}): Result<PacketImage[], DescriptionReviewError> {
  const images: PacketImage[] = [];
  for (const input of inputs) {
    const extension = extname(input.file).replace(/^\./, "");
    try {
      images.push({
        bytes: readFileSync(input.file),
        extension: extension === "" ? "bin" : extension,
        image: input.image,
      });
    } catch (error: unknown) {
      return err(DescriptionReviewErrors.inputUnreadable({ detail: errorMessage({ error }), path: input.file }));
    }
  }
  return ok(images);
}

/** Read the `--images` file, then every image it names. */
function imagesFrom({ imagesFile }: { imagesFile: string | undefined }): Result<PacketImage[], DescriptionReviewError> {
  if (imagesFile === undefined) {
    return ok([]);
  }
  return readText({ path: imagesFile })
    .andThen((text) => parseDescriptionImages({ source: imagesFile, text }))
    .andThen((inputs) => readImages({ inputs }));
}

/** Read every `--evidence` file. */
function evidenceFrom({ paths }: { paths: readonly string[] }): Result<PacketEvidence[], DescriptionReviewError> {
  const evidence: PacketEvidence[] = [];
  for (const path of paths) {
    const text = readText({ path });
    if (text.isErr()) {
      return err(text.error);
    }
    evidence.push({ contents: text.value, name: basename(path) });
  }
  return ok(evidence);
}

/** What a prepare reads from disk. */
interface PrepareInputs {
  readonly body: string;
  readonly comments: readonly DescriptionReviewComment[];
  readonly evidence: PacketEvidence[];
  readonly images: PacketImage[];
}

/**
 * The body, outgoing comments, images and evidence a prepare names, each read from disk, with the fleet-finding
 * record for `--branch` placed first among the evidence.
 */
function readPrepareInputs({
  args,
  home,
}: {
  args: GithubPrReviewPrepareArgs;
  home: string;
}): Result<PrepareInputs, DescriptionReviewError> {
  const bodyRead = readText({ path: args.bodyFile }).andThen((source) =>
    descriptionReviewBodyInput({ path: args.bodyFile, source }),
  );
  return bodyRead.andThen((body) =>
    readText({ path: args.commentsFile })
      .andThen((text) => parseDescriptionComments({ source: args.commentsFile, text }))
      .andThen((comments) =>
        imagesFrom({ imagesFile: args.imagesFile }).andThen((images) =>
          evidenceFrom({ paths: args.evidenceFiles })
            .andThen((cited) => withFindingEvidence({ branch: args.branch, cited, home }))
            .map((evidence) => ({ body, comments, evidence, images })),
        ),
      ),
  );
}

/**
 * The fleet-finding record for `--branch`, first, then every `--evidence` file in the order named. No `--branch`, or
 * a branch no finding row claims, leaves the cited files alone.
 */
function withFindingEvidence({
  branch,
  cited,
  home,
}: {
  branch: string | undefined;
  cited: readonly PacketEvidence[];
  home: string;
}): Result<PacketEvidence[], DescriptionReviewError> {
  if (branch === undefined) {
    return ok([...cited]);
  }
  const board = readFindingBoard({ home });
  if (board.isErr()) {
    const { handovers, why } = board.error;
    return err(DescriptionReviewErrors.inputUnreadable({ detail: why, path: handovers }));
  }
  return findingPacketEvidence({ branch, ...board.value }).map((record) =>
    record === undefined ? [...cited] : [record, ...cited],
  );
}

/** What a prepared packet hands the shell to print. */
interface PreparedPacket {
  /** What the store says about an earlier review of this description that was never recorded. */
  readonly notices: readonly string[];
  readonly diffBytes: number;
  readonly preparation: DescriptionReviewPreparation;
  readonly repoRoot: string;
}

/** The manifest a write of these inputs would send, read over the checkout's change set and rules. */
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
      repoDir: typeof args.cwd === "string" ? args.cwd : deps.cwd,
      repository: args.repository,
      title: args.title,
    },
  });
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
  const { body, comments, evidence, images } = inputs.value;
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
  // Read before the packet is written, so the packet being prepared never counts as an unrecorded earlier review.
  const notices = readUnrecordedReviewNotice({ home, want: manifest });
  const contents = {
    attachUploadPermitted: deps.attachUploadStanding({ home }).kind === "permitted",
    body,
    comments,
    evidence,
    existingComments,
    images,
    title: args.title,
  };
  return commitPacket({ contents, deps, home, manifest, reading: reading.value }).map((packet) => ({
    ...packet,
    notices,
  }));
}

/** The packet repository committed over everything the review binds, the patch the manifest reading read included. */
function commitPacket({
  contents,
  deps,
  home,
  manifest,
  reading,
}: {
  contents: Omit<PacketContents, "change" | "manifest" | "rules" | "rulesOrigin">;
  deps: GithubPrDescriptionReviewDeps;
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
  const prepared = await preparePacket({ args, deps, home });
  if (prepared.isErr()) {
    return failDescriptionReviewVerb({ deps, error: prepared.error, usage });
  }
  const { diffBytes, notices, preparation, repoRoot } = prepared.value;
  const maxDiffBytes = diffBytes + DIFF_HEADROOM_BYTES;
  const commands = descriptionReviewCommands({ home, maxDiffBytes, preparation, repoRoot });
  if (args.json) {
    deps.out({ line: JSON.stringify({ commands, notices, preparation, repoRoot }) });
    return EXIT_OK;
  }
  for (const line of [...notices, ...preparedPacketLines({ commands, preparation, repoRoot })]) {
    deps.out({ line });
  }
  return EXIT_OK;
}
