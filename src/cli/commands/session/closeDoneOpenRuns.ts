/**
 * The journal reads behind `session close-done`'s candidate holds (`../../../sessions/closeDoneCandidateHold.ts`): one
 * cached read per slug for the whole sweep, so the done evidence, the standing ruling and the open-run index all judge
 * the same snapshot and a failed read is said once, and the open-run index itself — built on its first question only,
 * so a sweep with no seat whose run is done reads no journal beyond its rows' own.
 */
import type { IngestError } from "#lib/ingestError.js";
import type { Result } from "#lib/result.js";
import type { HandoverDoc } from "../../../handover/doc.js";
import { type ParsedLedger, runStateOf } from "../../../handover/ledger.js";
import { writerOf } from "../../../handover/runOwner.js";
import { isSafeSlug, readRunJournal } from "../../../handover/runStore.js";
import { ownershipAmbiguousLines } from "../../../handover/unknownKind.js";
import { sameWorktree } from "../../../sessions/closeDone.js";
import type { OpenRunsAtWorktree } from "../../../sessions/closeDoneCandidateHold.js";

/** One slug's journal, read once per sweep. */
export type JournalRead = (args: { readonly slug: string }) => Result<ParsedLedger, IngestError>;

/**
 * A per-sweep journal reader that reads each slug at most once.
 *
 * @param runsDir the runs directory the journals live in
 * @returns the cached reader
 */
export function cachedJournalReader({ runsDir }: { runsDir: string }): JournalRead {
  const cache = new Map<string, Result<ParsedLedger, IngestError>>();
  return ({ slug }) => {
    const cached = cache.get(slug);
    if (cached !== undefined) {
      return cached;
    }
    const read = readRunJournal({ runsDir, slug });
    cache.set(slug, read);
    return read;
  };
}

/** The board's open runs by their current writer's worktree, and the journals that could not be read to say. */
interface OpenRunIndex {
  readonly open: readonly { readonly slug: string; readonly worktree: string }[];
  readonly unreadable: readonly string[];
}

/** Read every board doc's journal once and index its open run, if any, by its current writer's worktree. */
function buildOpenRunIndex({
  docs,
  readJournal,
}: {
  docs: readonly HandoverDoc[];
  readJournal: JournalRead;
}): OpenRunIndex {
  const open: { slug: string; worktree: string }[] = [];
  const unreadable: string[] = [];
  for (const doc of docs) {
    // A slug no journal file can be named after was never started, so it holds no seat. MEASURED on the live board
    // (`slopweaver session close-done --dry-run`): two docs carried a space in their slug, and reading them as
    // unreadable held every done seat.
    if (!isSafeSlug({ slug: doc.slug })) {
      continue;
    }
    const journal = readJournal({ slug: doc.slug });
    if (journal.isErr()) {
      unreadable.push(doc.slug);
      continue;
    }
    // A line that does not decode could be the claim that moves the run to another worktree, or onto this one.
    if (ownershipAmbiguousLines({ journal: journal.value }).length > 0) {
      unreadable.push(doc.slug);
      continue;
    }
    const events = journal.value.events;
    if (runStateOf({ events }).phase === "closed") {
      continue;
    }
    // A run whose writer named no worktree cannot be placed in any seat, so it holds none.
    const worktree = writerOf({ events })?.worktree;
    if (worktree !== undefined) {
      open.push({ slug: doc.slug, worktree });
    }
  }
  return { open, unreadable };
}

/**
 * Which open runs' current writer stands in a worktree, over every doc the board holds — the index built on the first
 * question and reused for every seat after it, cmux and app alike.
 *
 * Any journal that could not be read leaves every answer incomplete, so every question then answers `unreadable`,
 * naming those journals: a seat is kept on a read failure, never closed past one.
 *
 * @param docs the board's docs, already scanned by the sweep
 * @param readJournal the sweep's cached journal reader
 * @returns the lookup
 */
export function openRunsReader({
  docs,
  readJournal,
}: {
  docs: readonly HandoverDoc[];
  readJournal: JournalRead;
}): (args: { readonly worktree: string }) => OpenRunsAtWorktree {
  const built: OpenRunIndex[] = [];
  return ({ worktree }) => {
    if (built.length === 0) {
      built.push(buildOpenRunIndex({ docs, readJournal }));
    }
    const index = built[0]!;
    if (index.unreadable.length > 0) {
      return { kind: "unreadable", slugs: index.unreadable };
    }
    const slugs = index.open.filter((run) => sameWorktree({ a: worktree, b: run.worktree })).map((run) => run.slug);
    return { kind: "known", slugs };
  };
}
