/**
 * Carrying a passed unit's verdict into a fresh description review, check by check — pure.
 *
 * Why it exists: a fresh reviewer re-judges every unit, and its recall wobbles over identical bytes, so a pass after a
 * BROKEN one failed units whose text and evidence had not moved since a pass that held them. Measured: one pull
 * request's fourth review passed the one reworded sentence and failed two units unchanged since the third review,
 * which had passed both. Each fix bought a fresh finding on old text, so the lane never converged.
 *
 * What carries: a check the fresh pass marked broken on a unit becomes ok when the ONE newest earlier review on the same
 * head branch under the same rules held THAT check on every unit of the same kind with byte-identical text, and the check's dependency
 * (`UnitCarryDependency`, `./descriptionReviewCarryDependencies.ts`) holds. Which source is read, and whether it also read the same
 * evidence, is `./descriptionReviewUnitCarryEvidence.ts`. A check judged on the unit's own words against the rules
 * (`same-rules-unit`) carries from a source under the same rules even when the change set or `evidence/` moved, but
 * only for the same unit id and bytes, so a sentence moved into another line never inherits a rules verdict; from a
 * source that also read the same evidence it matches by kind and text, since a body line's number moves when a line
 * above it is edited. A check reading the change set, images, comments or `evidence/` carries only from a source over
 * the same evidence. Check 6, comparing the unit with its neighbours, carries only when no unit in its section changed
 * (`./descriptionReviewUnitSections.ts`, which holds the badges-and-explainer section, the `Checks` section and every
 * image at whole-description scope), so a changed neighbour can never be judged by an old verdict; check 4, the fold,
 * carries only when no unit changed at all. An `always-fresh` check (privacy) never carries.
 *
 * Why per check: measured over one branch's seven real passes replayed through `review-record`, the whole-unit test
 * (a source carried nothing for a text unless all six of its checks were ok) left every pass BROKEN, because a pass that
 * failed a unit on one check gave up the five it passed, and the next pass re-judged them.
 *
 * What never carries: a changed or new unit keeps every fresh status; a check the source did not hold on that text
 * carries nothing (every occurrence, so a passing duplicate never stands in for a failing one); a source is never
 * searched past the newest one on the same branch under the same rules; a check that any receipt recorded after the
 * source failed on that text, on the same branch in the same repository and packet schema, carries nothing whatever
 * evidence that receipt read, so a later verdict is never reached behind; and a fresh broken check with no reason fails
 * closed. Every override is returned with the fresh checks and reason it replaced, so an over-carry is findable
 * afterwards.
 *
 * The residue, stated: a rules violation an earlier CLEAN pass missed on byte-identical text at the same id rides
 * that pass, and a reviewer filing an evidence or cross-unit break under check 5 makes that break carry. The check
 * split in the property is what keeps the second rare; nothing here can see a misfiling.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { ReviewEvidenceLedger } from "../../codex/reviewEvidenceLedger.js";
import type { UnitCarryDependency } from "./descriptionReviewCarryDependencies.js";
import type { CarriedDescriptionUnit, ReviewedDescriptionUnit, UnitCheckStatus } from "./descriptionReviewTypes.js";
import {
  newestUnitCarrySource,
  sameHeadBranch,
  type UnitCarryContext,
  type UnitCarrySourceEvidence,
  type UnitLedgerSource,
} from "./descriptionReviewUnitCarryEvidence.js";
import {
  compareDescriptionReviewSections,
  type DescriptionReviewSectionComparison,
} from "./descriptionReviewUnitSections.js";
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

/** The kind a unit id names: `title`, `body`, `comment` or `image`. */
function kindOf({ id }: { id: string }): string {
  return id.slice(0, id.indexOf(":"));
}

/** The key a unit matches under: its kind and exact text, never its id. */
function matchKey({ unit }: { unit: { readonly id: string; readonly text: string } }): string {
  return JSON.stringify([kindOf({ id: unit.id }), unit.text]);
}

/** Whether `later` was recorded after `source`, in the order the newest source is ranked. */
function recordedAfter({ later, source }: { later: UnitLedgerSource; source: UnitLedgerSource }): boolean {
  return (
    (later.recordedAtIso.localeCompare(source.recordedAtIso) || later.receiptId.localeCompare(source.receiptId)) > 0
  );
}

/**
 * For every text, keyed as units match, the 1-based checks a receipt recorded after the source failed it on, on the
 * same head branch in the same repository and packet schema whatever evidence it read. Such a check carries nothing
 * for that text, so a later verdict on it is never reached behind when a newer review read other evidence; a later
 * failure of another check blocks nothing. Another branch's later failure is not later evidence about this branch, so
 * it blocks nothing here.
 */
function checksFailedLater({
  context,
  source,
  sources,
}: {
  context: UnitCarryContext;
  source: UnitLedgerSource;
  sources: readonly UnitLedgerSource[];
}): ReadonlyMap<string, ReadonlySet<number>> {
  const later = sources.filter(
    (one) =>
      sameHeadBranch({ headBranch: context.headBranch, source: one }) &&
      one.preparationSchemaVersion === context.preparationSchemaVersion &&
      one.manifest.repository === context.manifest.repository &&
      recordedAfter({ later: one, source }),
  );
  const failed = new Map<string, Set<number>>();
  for (const unit of later.flatMap((one) => one.reviewedUnitLedger)) {
    const key = matchKey({ unit });
    unit.checks.forEach((status, index) => {
      if (status !== "broken") {
        return;
      }
      const checks = failed.get(key);
      if (checks === undefined) {
        failed.set(key, new Set([index + 1]));
      } else {
        checks.add(index + 1);
      }
    });
  }
  return failed;
}

/** What one fresh unit shares with the source, for deciding which of its checks may carry. */
interface UnitMatch {
  /** How much of the fresh review's input the source shares. */
  readonly evidence: UnitCarrySourceEvidence;
  /**
   * Per check, 1 to n at index 0 to n-1: every source unit of the same kind and text held that check, there is at
   * least one, and no later receipt on the branch failed that check on that text.
   */
  readonly heldChecks: readonly boolean[];
  /** The source holds a unit with this unit's own id and text. */
  readonly sameId: boolean;
  /** No unit changed at all between the source and the fresh review. */
  readonly nothingChanged: boolean;
  /** Every unit in this unit's check-6 scope is unchanged (`./descriptionReviewUnitSections.ts`). */
  readonly sameSection: boolean;
}

/** Whether one check's dependency holds for a unit, given whether the source held that check and what it shares. */
function dependencyHolds({
  dependency,
  held,
  match,
}: {
  dependency: UnitCarryDependency;
  held: boolean;
  match: UnitMatch;
}): boolean {
  const sameEvidence = match.evidence === "same-evidence";
  switch (dependency) {
    case "always-fresh": {
      return false;
    }
    case "same-rules-unit": {
      return held && (sameEvidence || match.sameId);
    }
    case "same-rules-section": {
      return held && match.sameSection;
    }
    case "same-rules-description": {
      return held && match.nothingChanged;
    }
    case "same-evidence-unit": {
      return held && sameEvidence;
    }
    case "same-evidence-description": {
      return held && sameEvidence && match.nothingChanged;
    }
    default: {
      const unknown: never = dependency;
      return unknown;
    }
  }
}

/** The source's units keyed as units match, every duplicate of one key kept together. */
function unitsByMatchKey({
  ledger,
}: {
  ledger: readonly ReviewedDescriptionUnit[];
}): ReadonlyMap<string, readonly ReviewedDescriptionUnit[]> {
  const byText = new Map<string, ReviewedDescriptionUnit[]>();
  for (const unit of ledger) {
    const key = matchKey({ unit });
    const existing = byText.get(key);
    if (existing === undefined) {
      byText.set(key, [unit]);
    } else {
      existing.push(unit);
    }
  }
  return byText;
}

/**
 * What one fresh unit shares with the source, or undefined when it may carry nothing at all: the source holds no unit
 * of its kind and text, or the fresh review gave no reason for its break. Which checks the source held is judged one
 * check at a time, so a source that failed a unit on one check still carries the checks it passed.
 */
function unitMatchOf({
  unit,
  byText,
  failedLater,
  evidence,
  sections,
}: {
  unit: FreshReviewedUnit;
  byText: ReadonlyMap<string, readonly ReviewedDescriptionUnit[]>;
  failedLater: ReadonlyMap<string, ReadonlySet<number>>;
  evidence: UnitCarrySourceEvidence;
  sections: DescriptionReviewSectionComparison;
}): UnitMatch | undefined {
  const key = matchKey({ unit });
  const matches = byText.get(key);
  if (matches === undefined || unit.why === null) {
    return undefined;
  }
  const blocked = failedLater.get(key);
  const sameShape = matches.every((one) => one.checks.length === unit.checks.length);
  return {
    evidence,
    heldChecks: unit.checks.map(
      (_status, index) =>
        sameShape && matches.every((one) => one.checks[index] === "ok") && blocked?.has(index + 1) !== true,
    ),
    nothingChanged: sections.descriptionUnchanged,
    sameId: matches.some((one) => one.id === unit.id),
    sameSection: sections.unchangedCheckSixScopeUnitIds.has(unit.id),
  };
}

/** The 1-based checks a fresh unit may carry, empty when none. */
function carriableChecks({
  unit,
  match,
  dependencies,
}: {
  unit: FreshReviewedUnit;
  match: UnitMatch;
  dependencies: readonly UnitCarryDependency[];
}): readonly number[] {
  if (unit.why === null || dependencies.length !== unit.checks.length) {
    return [];
  }
  return unit.checks.flatMap((status, index) =>
    status === "broken" &&
    dependencyHolds({ dependency: dependencies[index]!, held: match.heldChecks[index] === true, match })
      ? [index + 1]
      : [],
  );
}

/**
 * Carry each eligible check of each unchanged unit from the newest receipt under the same rules.
 *
 * @param context what the fresh review was bound to
 * @param freshUnits the fresh ledger, one unit per packet unit
 * @param sources every earlier receipt carrying a unit ledger
 * @param dependencies what each check, 1 to n in order, must share with the source before it carries
 * @returns the effective ledger, its verdict and every override
 */
export function decideUnitCarry({
  context,
  freshUnits,
  sources,
  dependencies,
}: {
  context: UnitCarryContext;
  freshUnits: readonly FreshReviewedUnit[];
  sources: readonly UnitLedgerSource[];
  dependencies: readonly UnitCarryDependency[];
}): UnitCarryDecision {
  const chosen = newestUnitCarrySource({ context, sources });
  if (chosen === undefined) {
    return {
      carried: [],
      sourceReceiptId: null,
      units: freshUnits.map((unit) => ({ checks: unit.checks, id: unit.id, text: unit.text })),
      verdict: freshUnits.some((unit) => unit.checks.includes("broken")) ? "BROKEN" : "CLEAN",
    };
  }
  const { source, evidence } = chosen;
  const byText = unitsByMatchKey({ ledger: source.reviewedUnitLedger });
  const sections = compareDescriptionReviewSections({ fresh: freshUnits, source: source.reviewedUnitLedger });
  const failedLater = checksFailedLater({ context, source, sources });
  const carried: CarriedDescriptionUnit[] = [];
  const units = freshUnits.map((unit): ReviewedDescriptionUnit => {
    const match = unitMatchOf({ byText, evidence, failedLater, sections, unit });
    if (match === undefined) {
      return { checks: unit.checks, id: unit.id, text: unit.text };
    }
    const checks = carriableChecks({ dependencies, match, unit });
    if (checks.length === 0 || unit.why === null) {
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
  return {
    carried,
    sourceReceiptId: source.receiptId,
    units,
    verdict: units.some((unit) => unit.checks.includes("broken")) ? "BROKEN" : "CLEAN",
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
      `  carried ${one.unitId} check(s) ${one.carriedChecks.join(", ")} from receipt ${one.fromReceiptId}, which held the same text under the same review rules; the fresh review said: ${one.freshReason}`,
  );
}
