/**
 * Carrying a passed unit's verdict into a fresh description review, check by check — pure.
 *
 * Why it exists: a fresh reviewer re-judges every unit, and its recall wobbles over identical bytes, so a pass after a
 * BROKEN one failed units whose text and evidence had not moved since a pass that held them. Measured: one pull
 * request's fourth review passed the one reworded sentence and failed two units unchanged since the third review,
 * which had passed both. Each fix bought a fresh finding on old text, so the lane never converged.
 *
 * What carries: a check the fresh pass marked broken on a unit becomes ok when the ONE newest earlier review over the
 * same evidence held that check on a unit of the same kind with byte-identical text. Same evidence means the same
 * packet schema, the same packet README bytes, and a manifest equal in every field but the three description digests
 * (`titleSha256`, `bodySha256`, `commentsSha256`), compared through the manifest digest so a field added later is
 * bound without being named. The comments already on the pull request are compared on their own: the same digest, or
 * the round the source read as outgoing posted byte for byte as exactly one new GitHub review
 * (`./descriptionReviewPostedRound.ts`), the fresh write posting none, and every other comment hashing to the source's
 * own digest. That is the first write after a push opened the pull request with its walkthrough, whose reviewed round
 * moved from outgoing to existing and used to cost every unit a fresh judgement. A schema-7 source is bound to the edit its reviewer read rather than to the change digest,
 * so a rebase that moved only the base under that same edit still matches (`./descriptionPatchEvidence.ts`); a schema-6
 * source, which stored no patch evidence, still needs the change digest byte for byte. A unit matches by kind and text, never by id: a body line's number moves when a line
 * above it is edited, and an id is a location rather than content.
 *
 * Which checks carry is the caller's to name, because whether a check reads the unit alone is a fact about the
 * property's wording, not about this module. A check judged on the unit's own words against bound evidence
 * (`unitLocalChecks`) carries whenever the unit is unchanged. Any other check — one comparing the unit with other
 * units, its place in the body, or a referent on another line — carries only when no unit changed at all, so a
 * changed neighbour can never be judged by an old verdict.
 *
 * What never carries: a changed or new unit keeps every fresh status; a source whose effective checks on that text
 * were not all ok carries nothing for it (every occurrence, so a passing duplicate never stands in for a failing
 * one); a source is never searched past the newest eligible one; a text that any receipt recorded after the source
 * failed, in the same repository and packet schema, carries nothing whatever evidence that receipt read, so a later
 * verdict is never reached behind; and a fresh broken check with no reason fails closed. Every override is returned with the fresh checks and reason it
 * replaced, so an over-carry is findable afterwards.
 *
 * The residue, stated: a reviewer filing a cross-unit break under a unit-local check makes that break carry. The
 * check split in the property is what keeps that rare; nothing here can see a misfiling.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { ReviewEvidenceLedger } from "../../codex/reviewEvidenceLedger.js";
import { compareDescriptionPatches, type DescriptionPatchReading } from "./descriptionPatchEvidence.js";
import { manifestSha256Of } from "./descriptionReview.js";
import { sameExistingCommentsUpToPostedRound } from "./descriptionReviewPostedRound.js";
import type {
  CarriedDescriptionUnit,
  DescriptionReviewManifest,
  ExistingPullRequestComment,
  ReviewedDescriptionUnit,
  UnitCheckStatus,
} from "./descriptionReviewTypes.js";
import type { DescriptionReviewUnit } from "./descriptionReviewUnits.js";

/** One unit as a fresh per-check ledger answered it. */
export interface FreshReviewedUnit {
  readonly id: string;
  readonly text: string;
  /** Checks 1 to n, in order. */
  readonly checks: readonly UnitCheckStatus[];
  /** The fresh reason; null exactly when every check is ok. */
  readonly why: string | null;
}

/** What a carry needs from an earlier receipt, whichever schema wrote it. */
interface UnitLedgerSourceFields {
  readonly receiptId: string;
  readonly recordedAtIso: string;
  readonly manifest: DescriptionReviewManifest;
  readonly preparationSchemaVersion: number;
  readonly packetReadmeSha256: string;
  /** The comments already on the pull request when its reviewer read it, as the receipt copied them. */
  readonly reviewedExistingComments: readonly ExistingPullRequestComment[];
  readonly reviewedUnitLedger: readonly ReviewedDescriptionUnit[];
}

/**
 * An earlier receipt a carry may read: a schema-7 one, bound to the edit its reviewer read, so a rebase that moved
 * only the base under that same edit still matches; or a schema-6 one, bound to its change digest byte for byte.
 */
export type UnitLedgerSource =
  | (UnitLedgerSourceFields & { readonly kind: "patch-bound"; readonly reviewedChange: DescriptionPatchReading })
  | (UnitLedgerSourceFields & { readonly kind: "digest-bound" });

/** What the fresh review was bound to, which a source must match. */
export interface UnitCarryContext {
  readonly manifest: DescriptionReviewManifest;
  readonly preparationSchemaVersion: number;
  readonly packetReadmeSha256: string;
  /** The change set the fresh review read, with its patch evidence. */
  readonly change: DescriptionPatchReading;
  /** The comments already on the pull request as the fresh review read them, superseded marks applied. */
  readonly existingComments: readonly ExistingPullRequestComment[];
}

/** The effective ledger after a carry, and every override that made it. */
export interface UnitCarryDecision {
  readonly verdict: "CLEAN" | "BROKEN";
  readonly units: readonly ReviewedDescriptionUnit[];
  readonly carried: readonly CarriedDescriptionUnit[];
  /** The receipt carried from, or null when no receipt was eligible. */
  readonly sourceReceiptId: string | null;
}

/**
 * The fresh units a per-check ledger answered, in units-file order.
 *
 * @param units the packet's units, in file order
 * @param ledger the fresh ledger, already held to those units
 * @returns one fresh unit per packet unit, or why the ledger is not per-check
 */
export function freshUnitsOf({
  units,
  ledger,
}: {
  units: readonly DescriptionReviewUnit[];
  ledger: ReviewEvidenceLedger;
}): Result<readonly FreshReviewedUnit[]> {
  const byId = new Map(ledger.lines.map((line) => [line.unitId, line]));
  const problems: string[] = [];
  const fresh: FreshReviewedUnit[] = [];
  for (const unit of units) {
    const line = byId.get(unit.id);
    if (line?.kind !== "checked") {
      problems.push(`the ledger gives ${unit.id} no per-check line`);
      continue;
    }
    fresh.push({ checks: line.checks, id: unit.id, text: unit.text, why: line.why });
  }
  return problems.length === 0 ? ok(fresh) : err(problems);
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
 * Whether a source read the same evidence as the fresh review: a schema-7 source the same edit
 * (`./descriptionPatchEvidence.ts`) with every other manifest field equal, a schema-6 source the same manifest bar
 * the description's own text, and either one the same existing comments up to its reviewed round being posted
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
  if (source.kind === "digest-bound") {
    return sameUnitCarryEvidence({ changeComparedElsewhere: false, reviewed: source.manifest, want: context.manifest });
  }
  return (
    sameUnitCarryEvidence({ changeComparedElsewhere: true, reviewed: source.manifest, want: context.manifest }) &&
    compareDescriptionPatches({ current: context.change, reviewed: source.reviewedChange }).kind === "same"
  );
}

/**
 * The one newest earlier receipt a carry may read: same packet schema, same README bytes, same evidence.
 *
 * @param context what the fresh review was bound to
 * @param sources every earlier receipt carrying a unit ledger
 * @returns the newest eligible source, or undefined
 */
export function newestUnitCarrySource({
  context,
  sources,
}: {
  context: UnitCarryContext;
  sources: readonly UnitLedgerSource[];
}): UnitLedgerSource | undefined {
  return sources
    .filter(
      (source) =>
        source.preparationSchemaVersion === context.preparationSchemaVersion &&
        source.packetReadmeSha256 === context.packetReadmeSha256 &&
        sourceEvidenceHolds({ context, source }),
    )
    .toSorted(
      (left, right) =>
        right.recordedAtIso.localeCompare(left.recordedAtIso) || right.receiptId.localeCompare(left.receiptId),
    )[0];
}

/** The kind a unit id names: `title`, `body`, `comment` or `image`. */
function kindOf({ id }: { id: string }): string {
  return id.slice(0, id.indexOf(":"));
}

/** The key a unit matches under: its kind and exact text, never its id. */
function matchKey({ unit }: { unit: { readonly id: string; readonly text: string } }): string {
  return JSON.stringify([kindOf({ id: unit.id }), unit.text]);
}

/** Whether two ledgers name the same units, ids and text, in the same order. */
function sameUnitSequence({
  fresh,
  source,
}: {
  fresh: readonly FreshReviewedUnit[];
  source: readonly ReviewedDescriptionUnit[];
}): boolean {
  return (
    fresh.length === source.length &&
    fresh.every((unit, index) => unit.id === source[index]!.id && unit.text === source[index]!.text)
  );
}

/** Whether `later` was recorded after `source`, in the order {@link newestUnitCarrySource} ranks receipts. */
function recordedAfter({ later, source }: { later: UnitLedgerSource; source: UnitLedgerSource }): boolean {
  return (
    (later.recordedAtIso.localeCompare(source.recordedAtIso) || later.receiptId.localeCompare(source.receiptId)) > 0
  );
}

/**
 * Every text, keyed as units match, that a receipt recorded after the source failed on any check, in the same
 * repository and packet schema whatever evidence it read. Such a text carries nothing, so a later verdict on it is
 * never reached behind when a newer review read other evidence.
 */
function textsFailedLater({
  context,
  source,
  sources,
}: {
  context: UnitCarryContext;
  source: UnitLedgerSource;
  sources: readonly UnitLedgerSource[];
}): ReadonlySet<string> {
  const later = sources.filter(
    (one) =>
      one.preparationSchemaVersion === context.preparationSchemaVersion &&
      one.manifest.repository === context.manifest.repository &&
      recordedAfter({ later: one, source }),
  );
  return new Set(
    later.flatMap((one) =>
      one.reviewedUnitLedger.filter((unit) => unit.checks.includes("broken")).map((unit) => matchKey({ unit })),
    ),
  );
}

/** The 1-based checks a fresh unit may carry from its matches, empty when none. */
function carriableChecks({
  unit,
  matches,
  unitLocalChecks,
  nothingChanged,
}: {
  unit: FreshReviewedUnit;
  matches: readonly ReviewedDescriptionUnit[];
  unitLocalChecks: readonly number[];
  nothingChanged: boolean;
}): readonly number[] {
  const heldEverywhere = matches.every(
    (match) => match.checks.length === unit.checks.length && match.checks.every((status) => status === "ok"),
  );
  if (matches.length === 0 || !heldEverywhere || unit.why === null) {
    return [];
  }
  return unit.checks.flatMap((status, index) => {
    const check = index + 1;
    return status === "broken" && (nothingChanged || unitLocalChecks.includes(check)) ? [check] : [];
  });
}

/**
 * Carry each eligible check of each unchanged unit from the newest eligible receipt.
 *
 * @param context what the fresh review was bound to
 * @param freshUnits the fresh ledger, one unit per packet unit
 * @param sources every earlier receipt carrying a unit ledger
 * @param unitLocalChecks the 1-based checks the property judges on the unit's own words and bound evidence alone
 * @returns the effective ledger, its verdict and every override
 */
export function decideUnitCarry({
  context,
  freshUnits,
  sources,
  unitLocalChecks,
}: {
  context: UnitCarryContext;
  freshUnits: readonly FreshReviewedUnit[];
  sources: readonly UnitLedgerSource[];
  unitLocalChecks: readonly number[];
}): UnitCarryDecision {
  const source = newestUnitCarrySource({ context, sources });
  const index = new Map<string, ReviewedDescriptionUnit[]>();
  for (const unit of source === undefined ? [] : source.reviewedUnitLedger) {
    const key = matchKey({ unit });
    const existing = index.get(key);
    if (existing === undefined) {
      index.set(key, [unit]);
    } else {
      existing.push(unit);
    }
  }
  const nothingChanged =
    source !== undefined && sameUnitSequence({ fresh: freshUnits, source: source.reviewedUnitLedger });
  const failedLater = source === undefined ? new Set<string>() : textsFailedLater({ context, source, sources });
  const carried: CarriedDescriptionUnit[] = [];
  const units = freshUnits.map((unit): ReviewedDescriptionUnit => {
    const key = matchKey({ unit });
    const matches = index.get(key);
    const checks =
      source === undefined || matches === undefined || failedLater.has(key)
        ? []
        : carriableChecks({ matches, nothingChanged, unit, unitLocalChecks });
    if (source === undefined || checks.length === 0 || unit.why === null) {
      return { checks: unit.checks, id: unit.id, text: unit.text };
    }
    carried.push({
      carriedChecks: checks,
      freshChecks: unit.checks,
      freshReason: unit.why,
      fromReceiptId: source.receiptId,
      unitId: unit.id,
    });
    const effective = unit.checks.map((status, position) => (checks.includes(position + 1) ? "ok" : status));
    return { checks: effective, id: unit.id, text: unit.text };
  });
  const broken = units.some((unit) => unit.checks.includes("broken"));
  return {
    carried,
    sourceReceiptId: source === undefined ? null : source.receiptId,
    units,
    verdict: broken ? "BROKEN" : "CLEAN",
  };
}

/**
 * The lines `github pr review-record` prints under its verdict, one per carried unit.
 *
 * @returns the lines, empty when nothing carried
 */
export function unitCarryNoticeLines({ carried }: { carried: readonly CarriedDescriptionUnit[] }): readonly string[] {
  return carried.map(
    (one) =>
      `  carried ${one.unitId} check(s) ${one.carriedChecks.join(", ")} from receipt ${one.fromReceiptId}, which held the same text over the same evidence; the fresh review said: ${one.freshReason}`,
  );
}
