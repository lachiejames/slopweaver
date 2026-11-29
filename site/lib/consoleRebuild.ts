/**
 * Whether a console child that did not answer was waiting on a rebuild of the built CLI, read from its stderr — so the
 * console names that cause rather than another one. MEASURED: a page read killed while its child waited out a stale
 * build answered "the store could not be read … is the store running?", naming a store nothing had asked.
 *
 * A child that meets a stale build prints one line the moment it starts waiting, and one above its refusal when its
 * wait runs out or its caller left it none (`src/builtCli/invocationGuard.ts`). A child whose rebuild LANDED prints a
 * third line and restarts in place on the same pipes (`src/builtCli/restart.ts`), so a later failure is the fresh
 * verb's own, never the rebuild's. So a wait is unresolved when one of those three exact openings is there and the
 * landed line is not. The generic `[stale-build]` tag alone is not enough: an open stale-build hatch prints it too,
 * with no wait at all.
 *
 * The openings are restated rather than imported — `site/` never imports `src/` — and pinned by
 * `site/__tests__/unit/consoleRebuild.test.ts` as `src/`'s own lines are by theirs. It imports NOTHING, for the reason
 * `./launcherQuiet.ts` gives.
 */

/** The opening of the line a console child prints as it starts waiting for a rebuild. */
export const REBUILD_WAITING_OPENING = "slopweaver: [stale-build] this build is stale; this console read waits up to ";

/** The opening of the line above a console child's refusal when its wait ran out. */
export const REBUILD_EXPIRED_OPENING = "slopweaver: [stale-build] this console read waited ";

/** The opening of the line above a console child's refusal when its caller left it no time to wait. */
export const REBUILD_NO_TIME_OPENING =
  "slopweaver: [stale-build] this console read had no time left inside its caller's ";

/** The opening of the line a console child prints when the rebuild it waited for landed and it restarts on it. */
export const REBUILD_LANDED_OPENING = "slopweaver: [stale-build] a rebuild landed ";

/**
 * Whether a child's stderr shows a rebuild wait it never got past: it waited, or was refused a wait, and no rebuild
 * landed.
 *
 * @param stderr everything the child wrote to stderr
 * @returns true when the child's outcome is the rebuild's, not the verb's
 */
export function unresolvedConsoleRebuild({ stderr }: { stderr: string }): boolean {
  const lines = stderr.split("\n");
  const openings = [REBUILD_WAITING_OPENING, REBUILD_EXPIRED_OPENING, REBUILD_NO_TIME_OPENING];
  const met = lines.some((line) => openings.some((opening) => line.startsWith(opening)));
  return met && !lines.some((line) => line.startsWith(REBUILD_LANDED_OPENING));
}
