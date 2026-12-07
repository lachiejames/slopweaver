/**
 * The transient-references gate's sort: a file's candidates, matched over its whole text by
 * `transientReferencePatterns.ts`, split into what is COUNTED and what is left as DATA by the regions each class
 * reads, with overlap between classes resolved by priority. Pure; `transientReferenceSpans.ts` holds the geometry.
 */

import type { ClassMatch, RegionKind, TextRegion } from "./transientReferencePatterns.js";
import { firstOfEachOverlap, overlaps, regionHolding } from "./transientReferenceSpans.js";

/** The regions a pattern's `reserved` form is allowed in: the data a test feeds in. */
const RESERVED_REGIONS: ReadonlySet<RegionKind> = new Set<RegionKind>(["fixture", "data"]);

/**
 * Sort a file's candidates into what is COUNTED and what is DATA. Pure.
 *
 * Counted: wholly inside a region of a kind the class reads, with the overlap between token classes resolved by
 * priority, so one reference is one finding. Data: a token-class candidate in a region its class does not read (a
 * test's fixture string, a code string a comment-only class skips), touching no counted match. Data is not debt —
 * a date a test feeds to date logic stays — so it is reported beside the count, never ratcheted. A candidate in a
 * JSON or JSONL `data` region its class does not read is dropped outright, neither counted nor reported, and so is
 * a reserved synthetic form in a fixture or `data` region; in any other region a reserved form is counted.
 *
 * @param candidates every class's matches over the whole file, in priority order (`candidateMatches`)
 * @param regions where the classes may read, sorted by start and never overlapping
 * @returns the counted matches and the data-shaped ones, each in source order
 */
export function classMatches({
  candidates,
  regions,
}: {
  candidates: readonly ClassMatch[];
  regions: readonly TextRegion[];
}): { readonly counted: readonly ClassMatch[]; readonly data: readonly ClassMatch[] } {
  const claimed: ClassMatch[] = [];
  const quotes: ClassMatch[] = [];
  const unread: ClassMatch[] = [];
  for (const found of candidates) {
    const region = regionHolding({ regions, span: found });
    const read = region !== undefined && found.reads.includes(region.kind);
    if (found.reserved && region !== undefined && read && RESERVED_REGIONS.has(region.kind)) {
      // A reserved synthetic form where a test's data is written: allowed, and claims nothing.
      continue;
    }
    if (!read && region?.kind === "data") {
      // A JSON date or digest no class reads is neither debt nor worth reporting: a data file is mostly that.
      continue;
    }
    if (!read) {
      unread.push(found);
    } else if (found.name === "attributed-quote") {
      quotes.push(found);
    } else if (!claimed.some((other) => overlaps({ a: found, b: other }))) {
      claimed.push(found);
    }
  }
  const counted = [...claimed, ...firstOfEachOverlap({ spans: quotes })];
  const data = firstOfEachOverlap({
    spans: unread.filter(
      (found) => found.name !== "attributed-quote" && !counted.some((other) => overlaps({ a: found, b: other })),
    ),
  });
  const bySource = (a: ClassMatch, b: ClassMatch): number => a.start - b.start;
  return { counted: counted.toSorted(bySource), data: data.toSorted(bySource) };
}
