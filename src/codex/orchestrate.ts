/**
 * Assembling a pass: prompt → bounded turns → record → artifact. The effectful shell over the pure core.
 *
 * A review of N properties runs each as its OWN pass — its own prompt, its own bound, its own thread, its
 * own artifact — fanned out through `createConcurrencyLimiter` (p-limit) from `src/lib/resilience.ts`. A
 * bespoke worker pool here would fail the `resilience-residue` gate, and rightly: the repo already owns
 * that primitive.
 *
 * The fan-out shape is the measured one. Five reviewers on five properties is the INTENDED shape of a
 * review, not an edge case: one call packing ~25 checks ran 1h50m across 115 exec calls and never
 * converged, because N properties in one call have no joint stopping condition. Each property here gets a
 * separate process-level question with its own conclusion, and one property failing does not erase its
 * siblings' artifacts.
 */

import { randomUUID } from "node:crypto";
import type { IngestError } from "../lib/ingestError.js";
import { createConcurrencyLimiter } from "../lib/resilience.js";
import { passEvidenceRoots } from "../stateHome.js";
import { writePassDiff } from "./artifactStore.js";
import type { LockedCodexClient } from "./client.js";
import { scratchUnavailable } from "./fatalOutcome.js";
import { capturePassTree, type ReviewDiff } from "./gitDiff.js";
import { parseContractedReviewAnswer, REVIEW_OUTPUT_SCHEMA } from "./output.js";
import type { AdmittedPass } from "./passAdmission.js";
import { type CompletedPass, type PassPublication, persistPass } from "./passPersist.js";
import { reviewPassProvenance, stableTree, withSnapshotCommit } from "./passProvenance.js";
import { reviewScope } from "./passRecord.js";
import { mintPassScratch } from "./passScratchStore.js";
import { runReviewPassWithPolicyRetry } from "./policyRetryPass.js";
import type { PassProfile } from "./profiles.js";
import { buildReviewPrompt } from "./prompt.js";
import type { ReviewEvidenceContract } from "./reviewEvidenceLedger.js";
import type { BoundedPassResult, DeadlineRuntime } from "./runPass.js";
import { captureContentTree, type TreeSnapshot } from "./snapshot.js";
import { freezeForPass } from "./snapshotPool.js";
import type { CodexEventSink, CodexPassTree, PassBound, ReviewProperty } from "./types.js";

export type { CompletedPass } from "./passPersist.js";

/**
 * Git's content address of the LIVE tree — the third reading {@link stableTree} needs the other half of.
 *
 * The snapshot's half comes free off {@link TreeSnapshot.contentTree}, which is a byproduct of a `write-tree`
 * that already succeeded, so only this half can fail. It returns `undefined` when there is no snapshot,
 * because then there is no third reading to take at all; a snapshot that EXISTS whose live counterpart could
 * not be read is a DISAGREEMENT rather than an absence of opinion, and {@link stableTree} is where that is
 * decided.
 *
 * @param repoRoot the live checkout to address
 * @param snapshot the frozen copy, or undefined when none was made
 * @returns the live content tree, or undefined when there is no snapshot or git refused
 */
function liveContentTreeOf({
  repoRoot,
  snapshot,
}: {
  repoRoot: string;
  snapshot: TreeSnapshot | undefined;
}): string | undefined {
  if (snapshot === undefined) {
    return undefined;
  }
  const captured = captureContentTree({ repoRoot });
  return captured.isOk() ? captured.value : undefined;
}

/**
 * Freeze the tree and establish what the pass will actually read — the two halves that must not be separated.
 *
 * Provenance BRACKETS the freeze, and that is a correction. The capture used to follow it, so a writer
 * advancing the checkout in between left the record naming a commit the pass never read — and because a plan
 * record's duplicate key IS its head, a later pass at that head was refused as an exact duplicate of a verdict
 * computed over different code. A Codex review reproduced it with a post-checkout hook, then a second one
 * showed two agreeing endpoints still prove nothing about the middle, which is why git's content address of
 * what the copy HOLDS is a third reading ({@link stableTree}). When the readings disagree the tree is recorded as UNCAPTURED
 * rather than as either head: `recordPassKey` cannot key a record with no tree, so an ambiguous pass can
 * never be anyone's duplicate.
 *
 * @param repoRoot the checkout to freeze
 * @internal exported for `subprocess/codex/freezeProvenance.test.ts` — the COMPOSITION is what broke, not
 *   either half: a working content-tree comparison wired to the wrong reading records nothing, and only real
 *   git over a real dirty repository says whether these three readings are taken of the same thing.
 * @returns the frozen copy (or undefined), the root the pass should read, and the provenance to record
 */
export function freezeWithProvenance({ repoRoot }: { repoRoot: string }): {
  readonly frozen: TreeSnapshot | undefined;
  readonly readRoot: string;
  readonly tree: CodexPassTree | undefined;
} {
  const before = capturePassTree({ cwd: repoRoot });
  const frozen = freezeForPass({ repoRoot });
  const stable = stableTree({
    after: capturePassTree({ cwd: repoRoot }),
    before,
    liveContentTree: liveContentTreeOf({ repoRoot, snapshot: frozen }),
    snapshotContentTree: frozen?.contentTree,
  });
  return {
    frozen,
    readRoot: frozen?.path ?? repoRoot,
    tree: withSnapshotCommit({ captured: stable, snapshotCommit: frozen?.commit }),
  };
}

/** The review prompt's arguments, gathered in one place so the turn stays a thin sequence. Pure. */
function reviewPrompt({
  contract,
  diff,
  diffPath,
  profile,
  property,
  repoRoot,
}: {
  contract: ReviewEvidenceContract | undefined;
  diff: ReviewDiff;
  diffPath: string;
  profile: PassProfile;
  property: ReviewProperty;
  repoRoot: string;
}): string {
  return buildReviewPrompt({
    contract,
    diffBytes: diff.bytes,
    diffPath,
    diffSha256: diff.sha256,
    profile,
    property,
    repoRoot,
  });
}

/** A review turn that never got a workspace: no snapshot was taken, so it names no commit and no pool. */
function noScratchTurn({ error }: { error: IngestError }): {
  readonly passResult: BoundedPassResult;
  readonly workspace: null;
  readonly snapshotCommit: undefined;
  readonly snapshotPoolRoot: undefined;
} {
  return {
    passResult: scratchUnavailable({ error }),
    snapshotCommit: undefined,
    snapshotPoolRoot: undefined,
    workspace: null,
  };
}

async function runReviewTurn({
  artifactId,
  bound,
  client,
  contract,
  diff,
  evidenceRoots,
  onEvent,
  profile,
  property,
  runtime,
  scratchRoot,
}: {
  artifactId: string;
  bound: PassBound;
  client: LockedCodexClient;
  contract: ReviewEvidenceContract | undefined;
  diff: ReviewDiff;
  evidenceRoots: readonly string[];
  onEvent?: CodexEventSink | undefined;
  profile: PassProfile;
  property: ReviewProperty;
  runtime: DeadlineRuntime;
  scratchRoot: string;
}): Promise<{
  readonly passResult: BoundedPassResult;
  readonly workspace: string | null;
  readonly snapshotCommit: string | undefined;
  readonly snapshotPoolRoot: string | undefined;
}> {
  const scratch = mintPassScratch({ artifactId, scratchRoot });
  if (scratch.isErr()) {
    return noScratchTurn({ error: scratch.error });
  }
  const diffFile = writePassDiff({ diff: diff.text, property, scratch: scratch.value });
  if (diffFile.isErr()) {
    return noScratchTurn({ error: diffFile.error });
  }
  // The diff is already frozen — it is text in a file. The SURROUNDING code is not, and a review that reads
  // beyond its diff (a caller, whether a helper already exists) is reading a tree the agent may be editing.
  // So the review arm gets the same frozen copy as the planning arm — taken when THIS PROPERTY'S slot opens,
  // which is why it is recorded as `snapshotCommit` and is NOT the record's `tree` (`reviewPassProvenance`).
  const frozen = freezeForPass({ repoRoot: diff.repoRoot });
  const readRoot = frozen?.path ?? diff.repoRoot;
  // A review, and only a review, earns one fresh thread after OpenAI's `cyber-policy` refusal: every refusal
  // measured was a review. The frozen copy is released only once both threads have settled.
  const passResult = await runReviewPassWithPolicyRetry({
    bound,
    client,
    evidenceRoots,
    onEvent,
    outputSchema: REVIEW_OUTPUT_SCHEMA,
    prompt: reviewPrompt({ contract, diff, diffPath: diffFile.value, profile, property, repoRoot: readRoot }),
    repoRoot: readRoot,
    runtime,
    validate: ({ response }) => parseContractedReviewAnswer({ contract, property, response }),
    workingDirectory: scratch.value,
  }).finally(() => frozen?.release());
  return { passResult, snapshotCommit: frozen?.commit, snapshotPoolRoot: frozen?.poolRoot, workspace: scratch.value };
}

/**
 * Run ONE review property as its own pass and persist its artifact.
 *
 * Takes ALREADY ADMITTED, ALREADY ROUTED work, exactly as `./planPass.ts`'s `runPlanPass` does: the fan-out admits and
 * routes each property when its own slot opens, then hands this the client that property was routed to.
 *
 * @param admitted admission's proof this property may run, never bound: its presence is the guarantee
 * @param client the locked Codex client for the destination this property was routed to
 * @param profile the review pass profile
 * @param property the single falsifiable claim
 * @param contract what the answer is held to beyond the shared shape; undefined for an ordinary property
 * @param diff the captured diff, supplied byte-identically to every property
 * @param diffTree the tree the DIFF came from, captured once for the whole fan-out and shared by every
 *   property. Never re-read here, which is the whole point — see {@link reviewPassProvenance}.
 * @param baseRef the base ref the diff came from
 * @param bound the explicit bound
 * @param runtime the clock/timer seam
 * @param publication the store the record is published to and the cache its artifact is written into — where,
 *   with the legacy tree, the tripwire treats a read as the pass prying into other passes' verdicts
 * @param scratchRoot `<runtime>/cp`, where the pass's own scratch is made and, once its record is published, removed
 * @param newId an id generator
 * @param onEvent receives each step of the pass as it happens; omit to run blind
 * @returns the completed pass, carrying the snapshot pool root: the slot was released when the turn settled, so the
 *   pool root travels on as the review's removal authority
 */
export async function runReviewProperty({
  client,
  profile,
  property,
  diff,
  diffTree,
  baseRef,
  bound,
  runtime,
  publication,
  scratchRoot,
  onEvent,
  contract,
  newId = () => randomUUID(),
}: {
  admitted: AdmittedPass;
  client: LockedCodexClient;
  profile: PassProfile & { readonly mode: "review" };
  property: ReviewProperty;
  contract?: ReviewEvidenceContract | undefined;
  diff: ReviewDiff;
  diffTree: CodexPassTree | undefined;
  baseRef: string;
  bound: PassBound;
  runtime: DeadlineRuntime;
  publication: PassPublication;
  scratchRoot: string;
  onEvent?: CodexEventSink | undefined;
  newId?: () => string;
}): Promise<CompletedPass> {
  const artifactId = newId();
  const evidenceRoots = passEvidenceRoots({ artifactRoot: publication.artifactRoot, home: publication.home });
  const turnArgs = { artifactId, bound, client, contract, diff, evidenceRoots, onEvent, profile, property };
  const turn = await runReviewTurn({ ...turnArgs, runtime, scratchRoot });
  const completed = await persistPass({
    fields: {
      artifactId,
      bound,
      passResult: turn.passResult,
      repoRoot: diff.repoRoot,
      requestedModel: client.model,
      runtime,
      scope: reviewScope({ baseRef, diff, profile, property }),
      tree: reviewPassProvenance({ diffTree, snapshotCommit: turn.snapshotCommit }),
      workspace: turn.workspace,
    },
    publication,
    scratchRoot,
  });
  return { ...completed, snapshotPoolRoot: turn.snapshotPoolRoot };
}

/**
 * Fan out a review across N properties, one bounded pass each, capped by an explicit concurrency.
 *
 * Every property receives the BYTE-IDENTICAL diff, so their verdicts are comparable and the artifact's
 * `diffSha256` means the same thing in each. `runOne` is called only once that property's slot OPENS, which
 * is where the CLI admits and then routes it — so a property queued behind others sees what they published
 * and is routed on the fleet as it stands when it starts, never on a reading taken before the fan-out.
 *
 * @param properties the falsifiable claims, one per pass
 * @param concurrency the explicit parallelism cap (no default — the caller chooses)
 * @param runOne how to admit, route and run a single property (injected so the fan-out is testable without a client)
 * @returns every property's outcome, in the order the properties were given
 */
export async function fanOutReview<Outcome>({
  properties,
  concurrency,
  runOne,
}: {
  properties: readonly ReviewProperty[];
  concurrency: number;
  runOne: (args: { property: ReviewProperty }) => Promise<Outcome>;
}): Promise<readonly Outcome[]> {
  const limit = createConcurrencyLimiter({ concurrency });
  return Promise.all(properties.map((property) => limit(() => runOne({ property }))));
}
