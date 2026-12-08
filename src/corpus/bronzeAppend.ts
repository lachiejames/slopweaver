/**
 * Where a bronze write lands and the one disk write it makes: records grouped into their source's bucket,
 * then serialised lines appended to that source's window file, its directory created first.
 *
 * A write the disk refuses (full, or a file where the source's directory belongs) comes back as this call's
 * `Err`, never a throw past it: a committer's caller names a failed commit as a coverage gap, and a throw
 * names nothing.
 */
import { mkdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { appendLines } from "#lib/appendSeparator.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeFs } from "#lib/safeBoundary.js";
import { fsyncDirectories } from "#lib/writeAtomic.js";
import { BRONZE_SOURCES } from "../integrations/corpusSources.js";
import { type CorpusRecord, type CorpusSource } from "./types.js";

/**
 * Group records into their per-source buckets, in {@link BRONZE_SOURCES} order (so the write order is
 * stable) and omitting empty sources. Pure.
 *
 * The iteration list matters: a record whose source is not in it is DROPPED, with no warning and no error —
 * the write reports `written: 0, deduped: N` and exits clean. This iterated the FETCH list, so the first
 * `self` records ever projected vanished at the door with a green run to show for it.
 *
 * @param records the redacted records
 * @returns a source → records map (only sources with records)
 */
export function bucketRecordsBySource({
  records,
}: {
  records: readonly CorpusRecord[];
}): Map<CorpusSource, CorpusRecord[]> {
  const buckets = new Map<CorpusSource, CorpusRecord[]>();
  for (const source of BRONZE_SOURCES) {
    const bucket = records.filter((record) => record.source === source);
    if (bucket.length > 0) {
      buckets.set(source, bucket);
    }
  }
  return buckets;
}

/**
 * Every directory a recursive `mkdirSync` just created, outermost first: `created` (what it returned, or
 * `undefined` when nothing was new) and each one below it down to `leaf`. Pure.
 *
 * @param created the first directory the recursive create made, as `mkdirSync` returns it
 * @param leaf the deepest directory that create was asked for
 * @returns the created directories, outermost first, or none
 */
export function createdDirectories({ created, leaf }: { created: string | undefined; leaf: string }): string[] {
  if (created === undefined) {
    return [];
  }
  const directories = [created];
  let current = created;
  for (const part of relative(created, leaf).split(sep)) {
    if (part.length > 0) {
      current = join(current, part);
      directories.push(current);
    }
  }
  return directories;
}

/**
 * Append lines to a bronze window file, each terminated by a newline, durably: the file, its directory, and
 * the entry of every directory this call had to create are fsynced before this returns.
 *
 * Durable because a cursor is built on it. Every watermarked source's cursor (`watermark.ts`) and the Outlook
 * delta anchor are written with `writeFileAtomic`, which fsyncs, and both are written only after this append
 * succeeds. A buffered append there let a power loss keep the cursor and lose the page it covered, so the
 * next run resumed past records that never reached disk. A source's first write creates its directory, so
 * that directory's own entry is flushed too, or the whole source could vanish behind its cursor.
 *
 * The directory flushes are `writeAtomic.ts`'s best-effort ones, exactly as the cursor's own is: a platform
 * that refuses a directory fsync gets the file's bytes on the device and no error.
 *
 * @param file the window file, its directory created when absent
 * @param lines serialised records, one per line, none carrying a newline of its own
 * @returns nothing on success, or the one line saying which write failed and why
 */
export function appendBronzeLines({ file, lines }: { file: string; lines: readonly string[] }): Result<void> {
  const wrote = safeFs({
    execute: () => {
      const leaf = dirname(file);
      const created = mkdirSync(leaf, { recursive: true });
      appendLines({ durable: true, path: file, text: `${lines.join("\n")}\n` });
      fsyncDirectories({ paths: createdDirectories({ created, leaf }) });
    },
    operation: "bronze.append",
    path: file,
  });
  if (wrote.isErr()) {
    return err([`bronze append to ${file} failed: ${wrote.error.message}`]);
  }
  return ok(undefined);
}
