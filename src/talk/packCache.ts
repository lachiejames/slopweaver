/**
 * Where the console voice's context pack is kept, and the mint's read of it: `<home cache>/talk/pack.json`, under the
 * OS cache directory (`../homeCache.ts`), never `$SLOPWEAVER_HOME`.
 *
 * A cache and not store material, because nothing reads it as the only copy: `talk pack --write` rebuilds it WHOLE
 * from the board, cmux, the chair's transcript, git, the autonomy register and the knowledge register on every write
 * (`../cli/commands/talk/packRun.ts`), and a mint that finds none already leaves it out with the reason and the
 * console's keeper writes the next one (`site/lib/packKeeper.ts`). Losing the file costs one gather.
 *
 * A cache directory that cannot be resolved is a TYPED refusal, never a read of the retired `$SLOPWEAVER_HOME/talk/pack.json`
 * — that file, where an older checkout left one, is residue nothing reads.
 */
import { readFileSync, statSync } from "node:fs";

import type { Result } from "#lib/result.js";

import { type HomeCacheError, homeCachePaths } from "../homeCache.js";
import { type PackAtMint, packForMint, packPastBound } from "./storedPack.js";

/**
 * Where one home's pack is kept. Creates nothing: the writer's atomic write makes the directory.
 *
 * @param home the Slopweaver home the pack answers for
 * @returns the path, or why the home's cache directory is unavailable
 */
export function talkPackCachePath({ home }: { home: string }): Result<string, HomeCacheError> {
  return homeCachePaths({ home }).map((paths) => paths.talkPackJson);
}

/**
 * The stored pack as a mint at `nowIso` carries it. A missing, irregular, oversized, unreadable or malformed file is
 * an ordinary `left-out` with its reason; only a cache directory that cannot be resolved is an error, so the caller
 * names an infrastructure fault rather than reading it as "no pack written yet".
 *
 * @param home the Slopweaver home the pack answers for
 * @param nowIso the mint's instant
 * @returns what the mint does with the pack, or why the cache cannot be resolved
 */
export function readStoredPack({ home, nowIso }: { home: string; nowIso: string }): Result<PackAtMint, HomeCacheError> {
  return talkPackCachePath({ home }).map((path) => packAtPath({ nowIso, path }));
}

/**
 * Read the pack at one resolved path. Stat before reading, and read only a regular file of a sane size: a FIFO at this
 * path would block a synchronous read forever, and this read sits in front of the mint.
 *
 * @param path where the pack is kept
 * @param nowIso the mint's instant
 * @returns what the mint does with the pack
 */
function packAtPath({ path, nowIso }: { path: string; nowIso: string }): PackAtMint {
  let size: number;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) {
      return { kind: "left-out", why: `${path} is not a regular file` };
    }
    size = stat.size;
  } catch {
    return packForMint({ nowIso, text: undefined });
  }
  const pastBound = packPastBound({ bytes: size, path });
  if (pastBound !== undefined) {
    return { kind: "left-out", why: pastBound };
  }
  try {
    return packForMint({ nowIso, text: readFileSync(path, "utf8") });
  } catch (cause) {
    return { kind: "left-out", why: `could not read ${path}: ${String(cause)}` };
  }
}
