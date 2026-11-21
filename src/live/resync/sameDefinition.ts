/**
 * Whether a stored resync row is already exactly what this build would write — the comparison both adoption paths
 * share: the planner's, which decides a pass's changes, and the writer's, which re-checks one under the lock.
 *
 * Pure: two definitions in, a verdict out.
 */
import type { RecipeDefinition } from "../automation/definition.js";

/**
 * The row this build derived before it stated a workspace — what an earlier pass wrote, and so a row this pass may
 * adopt and bring forward rather than read as somebody else's.
 *
 * @param definition a row, derived or stored
 * @returns the same row with no `workspace` key at all — a parsed row carries an unstated one as `undefined`
 */
export function unplacedShape({ definition }: { readonly definition: RecipeDefinition }): RecipeDefinition {
  const { workspace: _workspace, ...earlier } = definition;
  return earlier;
}

/**
 * Whether two definitions are the SAME ROW, every field compared.
 *
 * Not the planner's execution comparison, and the difference is the whole reason this exists. That comparison asks
 * "would running this do something different", which is the right question for an owned row. Adoption asks
 * a stricter one — "is this row already exactly what I would have written" — because adopting anything less
 * takes ownership of somebody else's edit. A comparison of only cadence and `onMissed` would adopt a row
 * differing only in `enabled` as unchanged and record it as owned.
 *
 * Key order is normalised RECURSIVELY so two equal rows cannot differ by how their JSON was written. The
 * obvious spelling — `JSON.stringify(value, Object.keys(value).toSorted())` — is wrong here and was the
 * first cut: an array replacer filters keys at EVERY level, so a nested key absent from the top-level list
 * is dropped rather than compared, and an unowned row carrying an extra `params` field was adopted.
 *
 * @returns whether the two rows are identical in every field
 */
export function sameDefinition({
  left,
  right,
}: {
  readonly left: RecipeDefinition;
  readonly right: RecipeDefinition;
}): boolean {
  return canonicalJson({ value: left }) === canonicalJson({ value: right });
}

/**
 * One value serialised with every object's keys sorted, at every depth, so two equal values always print alike.
 *
 * @param value any JSON-shaped value, a definition or one of its fields
 * @returns the canonical text
 */
export function canonicalJson({ value }: { readonly value: unknown }): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson({ value: entry })).join(",")}]`;
  }
  // `undefined` is checked before the stringify rather than after it. `JSON.stringify(undefined)` really
  // does answer `undefined` at runtime, while its type says `string`, so a `??` here is dead to the linter
  // and alive to the program — the one shape that would have compared two different rows as equal.
  if (value === undefined) {
    return "undefined";
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  // A key holding `undefined` is a key the file does not have: a write drops it, and the definition parser sets one on
  // every optional field a file omits. Counting it made every row read back from the store differ from the derived
  // row, so neither adoption path could ever match a real file.
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson({ value: entry })}`);
  return `{${entries.join(",")}}`;
}
