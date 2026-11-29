/**
 * The migration journal as the migrator will read it, from a checkout's own `supabase/migrations/`. Split from
 * `./lifecycle.ts`, which reads the DATABASE against it: this half touches only the checkout's files.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { readMigrationFiles } from "drizzle-orm/migrator";

import { err, ok, type Result } from "#lib/result.js";

import { type StoreError, StoreErrors } from "./errors.js";
import type { JournalMigration } from "./lifecycleCore.js";
import { firstLineOf, MIGRATIONS_DIR } from "./migrate.js";

/**
 * The journal as the migrator will read it: each entry's tag and generation instant from `_journal.json`,
 * zipped with the hash `readMigrationFiles` computes for the same position.
 *
 * `readMigrationFiles` is drizzle's own reader, so the hashes here are byte-for-byte what `migrate()`
 * records — a baseline written from them is one the migrator later agrees with.
 *
 * @param cwd the repository root the migrations directory is resolved from
 * @returns the journal, or the read failure
 * @internal
 */
export function readJournal({ cwd }: { cwd: string }): Result<readonly JournalMigration[], StoreError> {
  const folder = join(cwd, MIGRATIONS_DIR);
  try {
    const raw: unknown = JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8"));
    const entries = journalEntries({ raw });
    const files = readMigrationFiles({ migrationsFolder: folder });
    if (entries.length !== files.length) {
      return err(StoreErrors.journalMismatch({ entries: entries.length, files: files.length }));
    }
    // `!` rather than a coalesce: the lengths were just checked equal, so an absent entry would be a fault
    // in this function, and a migration recorded under an empty tag is worse than a crash.
    return ok(files.map((file, index) => ({ hash: file.hash, tag: entries[index]!.tag, when: file.folderMillis })));
  } catch (error: unknown) {
    return err(StoreErrors.journalUnreadable({ detail: firstLineOf({ error }), folder }));
  }
}

/**
 * The `entries` of a parsed journal, or none when the document is not a journal.
 *
 * @param raw the parsed JSON
 * @returns the entries' tags
 */
function journalEntries({ raw }: { raw: unknown }): readonly { readonly tag: string }[] {
  if (typeof raw !== "object" || raw === null || !("entries" in raw) || !Array.isArray(raw.entries)) {
    return [];
  }
  const out: { tag: string }[] = [];
  for (const entry of raw.entries as unknown[]) {
    if (typeof entry === "object" && entry !== null && "tag" in entry && typeof entry.tag === "string") {
      out.push({ tag: entry.tag });
    }
  }
  return out;
}
