/**
 * The one read every retired `live/recipe/` WHOLE-DOCUMENT file shares, for its one-time import into the store: the
 * file's bytes, a definite absence, or why it would not read. Each register's own `*HomeImport.ts` decodes what this
 * returns; nothing outside a `*HomeImport.ts` module reads a retired file, and none of them is read once the
 * register's row exists.
 *
 * Absence is only a definite `ENOENT` with nothing on the way: a dangling link answers ENOENT too, and reading that
 * as absent would import nothing over a registry that is really there. A FIFO or device is refused rather than read,
 * because `readFileSync` would block on one forever.
 */
import { lstatSync, readFileSync, statSync } from "node:fs";
import { relative } from "node:path";

import { err, ok, type Result } from "#lib/result.js";

/** Whether anything, a dangling symlink included, sits at the path itself. */
function pathEntryExists({ path }: { readonly path: string }): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * A retired registry file's bytes.
 *
 * @param path the retired file
 * @returns the bytes, `null` when nothing is there, or what was thrown reading it
 */
export function retiredFileBytes({
  path,
}: {
  readonly path: string;
}): Result<Buffer | null, { readonly cause: unknown }> {
  try {
    const entry = statSync(path, { throwIfNoEntry: false });
    if (entry !== undefined && !entry.isFile()) {
      return err({ cause: new Error("not a regular file") });
    }
    return ok(readFileSync(path));
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT" && !pathEntryExists({ path })) {
      return ok(null);
    }
    return err({ cause });
  }
}

/**
 * The single-stream ledger listing of one retired JSONL file: the file, its path relative to the home (every
 * imported line's `import_source`), and the empty stream a single-stream ledger writes.
 *
 * @param home the home the file lives under
 * @param path the retired file
 * @returns the one import file, listed whether or not it exists — the ledger import skips one that does not
 */
export function singleStreamImportFile({ home, path }: { home: string; path: string }): {
  readonly path: string;
  readonly relativePath: string;
  readonly stream: string;
} {
  return { path, relativePath: relative(home, path), stream: "" };
}
