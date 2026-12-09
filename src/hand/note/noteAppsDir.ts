/**
 * The cache directory one state home's floating-note bundles go in: `<cache>/hand-note-apps/<home key>`
 * (`../../cacheHome.ts` names the parent, `../../stateRuntime.ts` the key).
 *
 * Its own module rather than a function in `../../cacheHome.ts`, because the console imports that file and must reach
 * nothing but `node:` modules through it: a `Result` there would pull a package the console's build cannot resolve.
 */
import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { err, ok, type Result } from "#lib/result.js";

import { type CachePaths, cachePaths } from "../../cacheHome.js";
import { homeKeyOf } from "../../stateRuntime.js";

/** The one way naming a per-home cache child fails, carrying what was attempted and why it stopped. */
export interface CacheHomeError {
  readonly code: "CACHE_HOME_UNAVAILABLE";
  readonly message: string;
}

/**
 * The refusal, in one spelling.
 *
 * @param why what went wrong, finishing "the cache directory is unavailable: …"
 * @returns the typed error
 */
function cacheUnavailable({ why }: { why: string }): CacheHomeError {
  return { code: "CACHE_HOME_UNAVAILABLE", message: `the cache directory is unavailable: ${why}` };
}

/**
 * A path's real spelling through its nearest existing ancestor: the cache root need not exist yet, but a link
 * anywhere above it still decides where it really lands.
 *
 * @param path an absolute path
 * @returns the real path of its deepest existing ancestor, with the rest of the path joined back on
 */
function realThroughAncestors({ path }: { path: string }): string {
  const missing: string[] = [];
  let current = path;
  for (;;) {
    try {
      return join(realpathSync(current), ...missing.toReversed());
    } catch {
      const parent = dirname(current);
      if (parent === current) {
        return path;
      }
      missing.push(basename(current));
      current = parent;
    }
  }
}

/**
 * The directory one state home's floating-note bundles go in: `<cache>/hand-note-apps/<home key>`, the key taken
 * from the home's REAL path so two spellings of one home share it. Names it and creates nothing.
 *
 * Refused when the home has no real path, which would otherwise hash whatever string arrived, and when the cache
 * root resolves inside the home: an override there would put the home's own rebuildable files back into it.
 *
 * @param home the state home whose notes are meant
 * @param root the cache root; this process's own when omitted
 * @returns the per-home directory, or why it cannot be named
 */
export function handNoteAppsDir({ home, root }: { home: string; root?: string }): Result<string, CacheHomeError> {
  let realHome: string;
  try {
    realHome = realpathSync(home);
  } catch (cause) {
    return err(cacheUnavailable({ why: `the home ${home} has no real path: ${errorMessage({ error: cause })}` }));
  }
  let paths: CachePaths;
  try {
    paths = root === undefined ? cachePaths() : cachePaths({ root });
  } catch (cause) {
    return err(cacheUnavailable({ why: errorMessage({ error: cause }) }));
  }
  // Measured by `relative`, never a prefix, so a home of `/` contains everything.
  const fromHome = relative(realHome, realThroughAncestors({ path: resolve(paths.root) }));
  if (fromHome === "" || (!fromHome.startsWith("..") && !isAbsolute(fromHome))) {
    return err(cacheUnavailable({ why: `${paths.root} is inside the home ${realHome}` }));
  }
  return ok(join(paths.handNoteApps, homeKeyOf({ realHome })));
}
