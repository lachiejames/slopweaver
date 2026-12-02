/**
 * The names of the session harnesses, in a leaf with no imports: a pure module — a record schema, a parser — names a
 * harness without loading either one. `./harnessChoice.ts` reads them to parse `--harness` and to pick an
 * implementation.
 */

/** The harnesses a verb can be pointed at: a cmux workspace, or a card in the desktop app. */
export const HARNESS_NAMES = ["cmux", "app"] as const;

/** One harness's name. */
export type HarnessName = (typeof HARNESS_NAMES)[number];

/**
 * Where a NEW session opens when the caller names no harness: the desktop app. A verb that recovers a seat already
 * hosted somewhere names that seat's harness instead, so this default only ever places a session that did not exist.
 */
export const DEFAULT_HARNESS: HarnessName = "app";

/**
 * Which host a verb that addresses EXISTING sessions (list, send, stop, close, usage, picture) asks when the caller
 * names none: cmux, where every seat opened before {@link DEFAULT_HARNESS} became the app still runs. Naming
 * `--harness app` reaches the app's sessions.
 */
export const ADDRESSED_HARNESS: HarnessName = "cmux";
