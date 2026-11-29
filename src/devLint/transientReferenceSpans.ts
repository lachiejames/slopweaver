/**
 * The transient-references gate's span geometry: whether two half-open spans of a file's text share a character,
 * which region wholly holds a span, and which spans survive an overlap in their given order. Pure, and blind to what
 * a span matched: `transientReferencePatterns.ts` decides which class a span belongs to and which regions it reads.
 */

/**
 * Whether two half-open spans share a character.
 *
 * @returns true when the spans overlap by at least one character
 */
export const overlaps = ({ a, b }: { a: { start: number; end: number }; b: { start: number; end: number } }): boolean =>
  a.start < b.end && b.start < a.end;

/**
 * The region wholly containing a span, found by binary search.
 *
 * @param regions sorted by start and never overlapping
 * @returns the region holding the whole span, or `undefined` when no single region does
 */
export function regionHolding<R extends { start: number; end: number }>({
  regions,
  span,
}: {
  regions: readonly R[];
  span: { start: number; end: number };
}): R | undefined {
  let low = 0;
  let high = regions.length - 1;
  let found: R | undefined;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const region = regions[mid]!;
    if (region.start <= span.start) {
      found = region;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found !== undefined && span.end <= found.end ? found : undefined;
}

/**
 * The spans that share no character with an earlier one, in their given order.
 *
 * @param spans in priority order, the earlier winning an overlap
 * @returns each span no earlier span overlaps
 */
export function firstOfEachOverlap<S extends { start: number; end: number }>({
  spans,
}: {
  spans: readonly S[];
}): readonly S[] {
  return spans.filter((span, index) => !spans.slice(0, index).some((other) => overlaps({ a: span, b: other })));
}
