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
 * Where a NEW session opens when the caller names no harness: cmux, until an app update is proven to leave the fleet
 * running. Every app-hosted seat is a process group the app ends when it quits (`desktop/src/sessionHosting.ts`), so
 * an app Update, and a `desktop install` run from an app-hosted seat, each ended every seat, the chair among them,
 * and the fleet stayed down for hours because the chair was the one thing that reseats seats. The owner's ruling is
 * that the chair and seats run in cmux until the transition is done without taking the fleet down. This flips back
 * to the app only on that proof: an Update on the real installed app after which every hosted seat is live again
 * with no owner press.
 * `--harness app` still opens a card. A verb that recovers a seat already hosted somewhere names that seat's harness
 * instead, so this default only ever places a session that did not exist.
 */
export const DEFAULT_HARNESS: HarnessName = "cmux";

/**
 * Which host a verb that addresses EXISTING sessions (list, send, stop, close, usage, picture) asks when the caller
 * names none: cmux, where the chair and every new seat run. Naming `--harness app` reaches the app's sessions.
 */
export const ADDRESSED_HARNESS: HarnessName = "cmux";
