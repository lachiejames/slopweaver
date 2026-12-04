/**
 * Which earlier receipt a per-unit carry reads, and how much of the fresh review's input it shares — pure.
 *
 * A carry source is chosen in three steps. It must first have been recorded on the fresh review's HEAD BRANCH, compared
 * as the exact string each preparation recorded. Then it must share the fresh review's RULES: the same packet schema,
 * the same packet README bytes (which quote check 6's rulings), the same repository and the same `rules/` digest. The
 * newest such receipt is the source, and it is never searched past. Then it is classified: `same-evidence` when it also read
 * the same evidence (every manifest field bar the description's own digests, the same edit or change digest, and the
 * same existing comments up to its reviewed round being posted), else `same-rules`.
 *
 * Why two levels: a check judged on a unit's own words against the rules alone (check 5) cannot be refuted by a moved
 * change set or a new evidence record, so it carries from a `same-rules` source; a check that reads the change set,
 * images, comments or `evidence/` carries only from a `same-evidence` one (`./descriptionReviewUnitCarry.ts`).
 * Measured: one explainer sentence held all ok by a recorded pass was failed on check 6 by a later pass with its
 * bytes unchanged, after a one-file `.ts` lint fix moved the change set; and an earlier sentence flipped on
 * `mechanism-last` when only a fleet-finding record had been added to `evidence/`. Neither move could have changed a
 * verdict on the sentence's own words.
 *
 * Why the branch comes first: nothing else names which pull request a receipt belongs to, so with two branches under
 * review in one repository the newest receipt of EITHER was each one's source. Measured: a branch's second pass broke a
 * comment byte-identical to one its own earlier receipt held all ok, because another branch's receipt, recorded ten
 * seconds before, was newer and held no unit with that text. A renamed branch, and a receipt recorded before branches
 * were (schemas 6 and 7), is never a source: nothing stored proves the continuity, so a fresh review establishes it.
 */
import { compareDescriptionPatches, type DescriptionPatchReading } from "./descriptionPatchEvidence.js";
import { manifestSha256Of } from "./descriptionReview.js";
import { sameExistingCommentsUpToPostedRound } from "./descriptionReviewPostedRound.js";
import type {
  DescriptionReviewManifest,
  ExistingPullRequestComment,
  ReviewedDescriptionUnit,
} from "./descriptionReviewTypes.js";

/** What a carry needs from an earlier receipt, whichever schema wrote it. */
interface UnitLedgerSourceFields {
  readonly receiptId: string;
  readonly recordedAtIso: string;
  /** The head branch the receipt's packet was prepared for. */
  readonly headBranch: string;
  readonly manifest: DescriptionReviewManifest;
  readonly preparationSchemaVersion: number;
  readonly packetReadmeSha256: string;
  /** The comments already on the pull request when its reviewer read it, as the receipt copied them. */
  readonly reviewedExistingComments: readonly ExistingPullRequestComment[];
  readonly reviewedUnitLedger: readonly ReviewedDescriptionUnit[];
  /** The edit its reviewer read, so a rebase that moved only the base under that same edit still matches. */
  readonly reviewedChange: DescriptionPatchReading;
}

/** An earlier receipt a carry may read: a schema-8 one, which records its branch and the edit its reviewer read. */
export type UnitLedgerSource = UnitLedgerSourceFields;

/** What the fresh review was bound to, which a source must match. */
export interface UnitCarryContext {
  /** The head branch the fresh review's packet was prepared for. */
  readonly headBranch: string;
  readonly manifest: DescriptionReviewManifest;
  readonly preparationSchemaVersion: number;
  readonly packetReadmeSha256: string;
  /** The change set the fresh review read, with its patch evidence. */
  readonly change: DescriptionPatchReading;
  /** The comments already on the pull request as the fresh review read them, superseded marks applied. */
  readonly existingComments: readonly ExistingPullRequestComment[];
}

/** How much of the fresh review's input a source shares: its evidence too, or only its rules. */
export type UnitCarrySourceEvidence = "same-evidence" | "same-rules";

/** The source a carry reads, and how much of the fresh review's input it shares. */
export interface UnitCarrySourceMatch {
  readonly source: UnitLedgerSource;
  readonly evidence: UnitCarrySourceEvidence;
}

/**
 * Whether two manifests bind the same evidence outside the comments: every field but the title, body, outgoing
 * comments and existing comments digests, and the change digest too when the caller has compared the change sets'
 * edits itself. The existing comments are the caller's to compare, since the round a source read as outgoing moves
 * into them once the push posts it.
 *
 * @param want the manifest the fresh review was bound to
 * @param reviewed a manifest an earlier review was bound to
 * @param changeComparedElsewhere true when the change sets were already found to make the same edit
 * @returns true when only the description's own text, the comments, and the change digest when compared elsewhere,
 *   may differ
 */
export function sameUnitCarryEvidence({
  want,
  reviewed,
  changeComparedElsewhere,
}: {
  want: DescriptionReviewManifest;
  reviewed: DescriptionReviewManifest;
  changeComparedElsewhere: boolean;
}): boolean {
  const blank = {
    bodySha256: "",
    commentsSha256: "",
    existingCommentsSha256: "",
    titleSha256: "",
    ...(changeComparedElsewhere ? { changeDigest: "" } : {}),
  };
  return (
    manifestSha256Of({ manifest: { ...want, ...blank } }) === manifestSha256Of({ manifest: { ...reviewed, ...blank } })
  );
}

/**
 * Whether a source read the same evidence as the fresh review: the same edit (`./descriptionPatchEvidence.ts`) with
 * every other manifest field equal, and the same existing comments up to its reviewed round being posted
 * (`./descriptionReviewPostedRound.ts`).
 */
function sourceEvidenceHolds({ context, source }: { context: UnitCarryContext; source: UnitLedgerSource }): boolean {
  const commentsHold = sameExistingCommentsUpToPostedRound({
    currentComments: context.existingComments,
    reviewed: source.manifest,
    reviewedExistingComments: source.reviewedExistingComments,
    want: context.manifest,
  });
  if (!commentsHold) {
    return false;
  }
  return (
    sameUnitCarryEvidence({ changeComparedElsewhere: true, reviewed: source.manifest, want: context.manifest }) &&
    compareDescriptionPatches({ current: context.change, reviewed: source.reviewedChange }).kind === "same"
  );
}

/**
 * Whether a source was judged under the fresh review's rules: the same packet schema, the same packet README bytes,
 * the same repository and the same `rules/` digest.
 */
function sourceRulesHold({ context, source }: { context: UnitCarryContext; source: UnitLedgerSource }): boolean {
  return (
    source.preparationSchemaVersion === context.preparationSchemaVersion &&
    source.packetReadmeSha256 === context.packetReadmeSha256 &&
    source.manifest.repository === context.manifest.repository &&
    source.manifest.rulesSha256 === context.manifest.rulesSha256
  );
}

/**
 * Whether a receipt was recorded on the fresh review's head branch: the exact, case-sensitive string both preparations
 * recorded. A condition of its own beside {@link sourceRulesHold}, which says nothing about which pull request a
 * receipt belongs to.
 *
 * @param headBranch the fresh review's head branch
 * @param source an earlier receipt's head branch
 * @returns true when both name the same branch
 */
export function sameHeadBranch({
  headBranch,
  source,
}: {
  headBranch: string;
  source: { readonly headBranch: string };
}): boolean {
  return source.headBranch === headBranch;
}

/**
 * The one newest earlier receipt on the same head branch judged under the same rules, and whether it also read the
 * same evidence.
 *
 * @param context what the fresh review was bound to
 * @param sources every earlier receipt carrying a unit ledger and a head branch
 * @returns the newest source on the same branch under the same rules with its evidence level, or undefined when none is
 */
export function newestUnitCarrySource({
  context,
  sources,
}: {
  context: UnitCarryContext;
  sources: readonly UnitLedgerSource[];
}): UnitCarrySourceMatch | undefined {
  const newest = sources
    .filter((source) => sameHeadBranch({ headBranch: context.headBranch, source }))
    .filter((source) => sourceRulesHold({ context, source }))
    .toSorted(
      (left, right) =>
        right.recordedAtIso.localeCompare(left.recordedAtIso) || right.receiptId.localeCompare(left.receiptId),
    )[0];
  if (newest === undefined) {
    return undefined;
  }
  return {
    evidence: sourceEvidenceHolds({ context, source: newest }) ? "same-evidence" : "same-rules",
    source: newest,
  };
}
