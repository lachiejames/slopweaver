/**
 * The names of the session harnesses, in a leaf with no imports: a pure module — a record schema, a parser — names a
 * harness without loading either one. `./harnessChoice.ts` reads them to parse `--harness` and to pick an
 * implementation.
 */

/** The harnesses a verb can be pointed at: a cmux workspace, or a card in the desktop app. */
export const HARNESS_NAMES = ["cmux", "app"] as const;

/** One harness's name. */
export type HarnessName = (typeof HARNESS_NAMES)[number];
