/**
 * Which units of a fresh description review sit in a check-6 scope no edit touched since the carry source — pure.
 *
 * Why it exists: check 6 (a unit's place in the description, or its relation to another unit) used to carry only when
 * no unit changed at all. An author fixing a BROKEN review always changes something, so check 6 was re-judged on every
 * unit of every pass, and a fresh reviewer's recall wobbles over identical bytes. Measured over one pull request's ten
 * passes: two walkthrough comments untouched since the first pass, which held them, failed check 6 in the fourth, and
 * the explainer, untouched since the fifth, failed it in the sixth.
 *
 * A check-6 ruling relates a unit to the units around it, never to the whole description, with three exceptions
 * (`PLACEMENT_RULINGS`, `./descriptionReviewPacketReadme.ts`). So a unit's check-6 scope is its section:
 *
 * - the title alone, and each comment alone;
 * - a body section: a `## ` heading line and every body line up to the next one, the heading included.
 *
 * Kept at whole-description scope, unchanged only when no unit changed at all, exactly as before:
 *
 * - the body's FIRST section, holding the badges and the explainer: a risk or proof badge relates to the checks
 *   ("a check beside it reporting a real run of the changed surface contradicts it"), and the explainer is "the first
 *   thing a reviewer reads after the badges";
 * - the `Checks` section, the other end of that badge relation, since a reviewer may file the break on either unit;
 * - every image, which relates to the body line it proves.
 *
 * "One reason in both slots is refused too" crosses the two proof sections, and stays section-scoped on purpose: the
 * form refuses it before any review (`REASON_REPEATED`, `./descriptionWords.ts`), so no packet reaching a reviewer
 * carries it.
 *
 * A body section matches by the ordered text of every line in it, never by ids, since a body line's number moves when
 * a line above it changes; and only at the same place in the same sequence of section headings, so a section moved,
 * added or removed carries nothing, and two identical sections never trade verdicts by swapping places. The title and
 * a comment match by text and by MULTIPLICITY, so two identical comments on one side never borrow the one the source
 * held: their rulings read the comment alone, so its place among the others decides nothing. Everything here is
 * decided from values.
 *
 * The residue, stated: a rendered heading is recognised by its `## ` opening alone, so a body line opening that way
 * inside a fenced block starts a section too. That only ever splits a scope smaller than the real one, which is the
 * direction a section-scoped carry can afford, since every unit in the smaller scope is byte-identical anyway.
 */
import type { DescriptionReviewUnit } from "./descriptionReviewUnits.js";

/** What a fresh review's units share with a carry source's, for the checks that depend on more than the unit. */
export interface DescriptionReviewSectionComparison {
  /** The two ledgers name the same units, ids and text, in the same order. */
  readonly descriptionUnchanged: boolean;
  /** Every fresh unit whose whole check-6 scope is byte-identical in the source. */
  readonly unchangedCheckSixScopeUnitIds: ReadonlySet<string>;
}

/** One unit's check-6 scope: the description, or a section matched by its key. */
type CheckSixScope = { readonly kind: "description" } | { readonly kind: "section"; readonly key: string };

/** The heading opening a body section, as the rendered body writes it. */
const SECTION_HEADING = "## ";

/** The heading text of the body section held at whole-description scope beside the first one. */
const CHECKS_HEADING_TEXT = "Checks";

/** The kind a unit id names: `title`, `body`, `comment` or `image`. */
function kindOf({ id }: { id: string }): string {
  return id.slice(0, id.indexOf(":"));
}

/** A body unit's 1-based line number. */
function bodyLine({ id }: { id: string }): number {
  return Number(id.slice(id.indexOf(":") + 1));
}

/** The tag that closes a rendered heading's anchor, which the visible heading text follows. */
const ANCHOR_CLOSE = "</a>";

/**
 * A heading's visible text: what follows its last closing anchor tag, so `## <a name="checks"></a>Checks` reads
 * `Checks`, and a heading with no anchor reads as written. Nothing is stripped, because the text is only compared.
 */
function headingText({ text }: { text: string }): string {
  const rest = text.slice(SECTION_HEADING.length);
  const anchorEnd = rest.lastIndexOf(ANCHOR_CLOSE);
  return (anchorEnd === -1 ? rest : rest.slice(anchorEnd + ANCHOR_CLOSE.length)).trim();
}

/**
 * Each unit's check-6 scope, keyed by unit id.
 *
 * @param units one ledger's units
 * @returns the scope of every unit in it
 */
function checkSixScopes({ units }: { units: readonly DescriptionReviewUnit[] }): ReadonlyMap<string, CheckSixScope> {
  const scopes = new Map<string, CheckSixScope>();
  const body = units
    .filter((unit) => kindOf({ id: unit.id }) === "body")
    .toSorted((a, b) => bodyLine({ id: a.id }) - bodyLine({ id: b.id }));
  const sections: DescriptionReviewUnit[][] = [];
  for (const unit of body) {
    const current = sections.at(-1);
    if (current === undefined || unit.text.startsWith(SECTION_HEADING)) {
      sections.push([unit]);
    } else {
      current.push(unit);
    }
  }
  const headings = sections.map((section) => section[0]!.text);
  sections.forEach((section, index) => {
    const heading = section[0]!;
    const isChecks =
      heading.text.startsWith(SECTION_HEADING) && headingText({ text: heading.text }) === CHECKS_HEADING_TEXT;
    const scope: CheckSixScope =
      index === 0 || isChecks
        ? { kind: "description" }
        : { key: JSON.stringify(["body", headings, index, section.map((unit) => unit.text)]), kind: "section" };
    for (const unit of section) {
      scopes.set(unit.id, scope);
    }
  });
  for (const unit of units) {
    const kind = kindOf({ id: unit.id });
    if (kind === "title" || kind === "comment") {
      scopes.set(unit.id, { key: JSON.stringify([kind, [unit.text]]), kind: "section" });
    } else if (kind !== "body") {
      scopes.set(unit.id, { kind: "description" });
    }
  }
  return scopes;
}

/** How many units sit under each section key, which counts each section by its length times its occurrences. */
function sectionCounts({ scopes }: { scopes: ReadonlyMap<string, CheckSixScope> }): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const scope of scopes.values()) {
    if (scope.kind !== "section") {
      continue;
    }
    const seen = counts.get(scope.key);
    counts.set(scope.key, seen === undefined ? 1 : seen + 1);
  }
  return counts;
}

/**
 * Compare a fresh review's units with a carry source's: whether nothing changed at all, and which fresh units sit in a
 * check-6 scope that is byte-identical, and equally often present, in the source.
 *
 * @param fresh the fresh review's units, in units-file order
 * @param source the carry source's stored units, in the order it stored them
 * @returns the comparison the check-6 carry reads
 */
export function compareDescriptionReviewSections({
  fresh,
  source,
}: {
  fresh: readonly DescriptionReviewUnit[];
  source: readonly DescriptionReviewUnit[];
}): DescriptionReviewSectionComparison {
  const descriptionUnchanged =
    fresh.length === source.length &&
    fresh.every((unit, index) => unit.id === source[index]!.id && unit.text === source[index]!.text);
  const freshScopes = checkSixScopes({ units: fresh });
  const freshCounts = sectionCounts({ scopes: freshScopes });
  const sourceCounts = sectionCounts({ scopes: checkSixScopes({ units: source }) });
  const unchanged = new Set<string>();
  for (const [id, scope] of freshScopes) {
    const sameScope =
      scope.kind === "description" ? descriptionUnchanged : freshCounts.get(scope.key) === sourceCounts.get(scope.key);
    if (sameScope) {
      unchanged.add(id);
    }
  }
  return { descriptionUnchanged, unchangedCheckSixScopeUnitIds: unchanged };
}
