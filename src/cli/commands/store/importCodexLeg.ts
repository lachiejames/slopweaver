/**
 * The `codex` leg of `store import-fleet`: every pass directory under the pre-store tree, read byte for byte into
 * `codex_pass`. A row already carrying its bytes is left alone, one carrying none has them filled, and one whose
 * stored bytes differ from the files is named and overwritten on neither side (`importCodexPasses`). A finished pass
 * whose record will not project is refused by id AND stored as an unreadable sentinel, so the scan keeps counting it
 * the way main's filesystem scan did (`../../../store/fleet/codexPassSentinel.ts`).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

import { isStoredPassIdShape } from "../../../codex/ledgerStore.js";
import type { StoreClient } from "../../../store/client.js";
import { projectCodexPass } from "../../../store/fleet/codexPass.js";
import { clearStaleSentinels, importCodexPasses, retireSourceGone } from "../../../store/fleet/codexPassImport.js";
import { derivedPassId, unprojectablePassRow } from "../../../store/fleet/codexPassSentinel.js";
import { FleetImportErrors } from "../../../store/fleet/errors.js";
import type { NewCodexPassRecord } from "../../../store/schema/runs.js";
import { codexPassDirs, readBytesIfPresent } from "./codexPassDirs.js";
import { FLUSH_ROWS, type LegOutcome, type LegTally, newTally, outcomeOf } from "./importFleetCore.js";
import { EXPECT_RETIRED_FLAG } from "./importFleetUsage.js";

/** What the leg counts beyond the shared tally, for its notes. */
interface CodexLegCounts {
  /** Pass ids this home's tree holds a directory for, finished or not: the rows a retirement leaves alone. */
  readonly present: Set<string>;
  /** Byte-less rows retired as source-gone, their legacy directory gone. */
  retired: number;
  /** Whether this run opened no store, so it judged no byte-less row. */
  readonly dry: boolean;
  cleared: number;
  filled: number;
  notPassIds: number;
  nulsReplaced: number;
  passesWithNul: number;
  /** Every sentinel this run built, by id: the set a rerun keeps, and its size the note's count. */
  readonly sentinels: Set<string>;
  unpublished: number;
  /** A batch this run failed to write, which may hold the row that replaces a sentinel: nothing is cleared then. */
  writeFailed: boolean;
}

/** Write one batch and fold its outcome into the tally and counts; a dry run writes nothing. */
async function flushCodexRows({
  client,
  counts,
  orchestrationDir,
  pending,
  tally,
}: {
  client: StoreClient | undefined;
  counts: CodexLegCounts;
  orchestrationDir: string;
  pending: NewCodexPassRecord[];
  tally: LegTally;
}): Promise<void> {
  const rows = pending.splice(0, pending.length);
  if (client === undefined || rows.length === 0) {
    return;
  }
  const imported = await importCodexPasses({ client, rows });
  if (imported.isErr()) {
    tally.refused.push(FleetImportErrors.legWriteFailed({ path: orchestrationDir, reason: imported.error.message }));
    counts.writeFailed = true;
    return;
  }
  tally.written += imported.value.written;
  counts.filled += imported.value.filled;
  for (const { id, columns } of imported.value.diverged) {
    tally.refused.push(FleetImportErrors.codexPassDiverged({ columns, id, path: join(orchestrationDir, id) }));
  }
}

/** Queue the unreadable sentinel for a finished pass the import could not turn into its row. */
function pushSentinel({
  artifactBytes,
  counts,
  dir,
  home,
  id,
  pending,
  reason,
  recordBytes,
}: {
  artifactBytes: Buffer;
  counts: CodexLegCounts;
  dir: string;
  home: string;
  id: string;
  pending: NewCodexPassRecord[];
  reason: string;
  recordBytes: Buffer;
}): void {
  const createdAt = statSync(join(dir, "artifact.md")).mtime;
  pending.push(unprojectablePassRow({ artifactBytes, createdAt, home, id, reason, recordBytes }));
  counts.sentinels.add(id);
}

/**
 * Read one pass directory into a pending row, or a refusal on the tally and a sentinel in its place.
 *
 * The exact bytes travel beside the decoded text: every gate reads the bytes, and the text is only what the
 * searchable columns are projected from. A directory with no `artifact.md` is skipped and counted: the artifact was
 * published last, so its absence is a pass that never finished, which main's ledger never counted and which must not
 * become witness evidence by being imported. Every FINISHED pass main counted reaches the store: one whose record
 * will not project, or whose directory is not named by a pass id (a uuid column cannot hold the name), is stored as
 * an unreadable sentinel, because main's scan read every finished directory and the witness read refuses on any one
 * it cannot judge.
 */
function readPassDir({
  counts,
  dir,
  home,
  pending,
  tally,
}: {
  counts: CodexLegCounts;
  dir: string;
  home: string;
  pending: NewCodexPassRecord[];
  tally: LegTally;
}): void {
  const artifactBytes = readBytesIfPresent({ path: join(dir, "artifact.md") });
  const named = isStoredPassIdShape({ artifactId: basename(dir) });
  if (artifactBytes === null) {
    if (named) {
      counts.unpublished += 1;
    } else {
      counts.notPassIds += 1;
    }
    return;
  }
  const recordBytes = readFileSync(join(dir, "record.json"));
  if (!named) {
    const id = derivedPassId({ name: basename(dir) });
    const reason = `${dir} is a finished pass directory not named by a pass id (a UUID)`;
    pushSentinel({ artifactBytes, counts, dir, home, id, pending, reason, recordBytes });
    return;
  }
  const projected = projectCodexPass({
    artifactText: artifactBytes.toString("utf8"),
    id: basename(dir),
    path: dir,
    recordText: recordBytes.toString("utf8"),
  });
  if (projected.isErr()) {
    tally.refused.push(projected.error);
    const reason = projected.error.message;
    pushSentinel({ artifactBytes, counts, dir, home, id: basename(dir), pending, reason, recordBytes });
    return;
  }
  tally.projected += 1;
  pending.push({ ...projected.value.row, artifactBytes, recordBytes });
  if (projected.value.nulsReplaced > 0) {
    counts.nulsReplaced += projected.value.nulsReplaced;
    counts.passesWithNul += 1;
  }
}

/**
 * Delete every sentinel this run did not build again: its legacy directory was fixed (the real row replaced it) or
 * removed, and main stopped counting a removed directory too. A failure refuses the leg, so a sentinel is never
 * silently left or silently lost. A dry run deletes nothing, and neither does a run that failed to write a batch: that
 * batch may hold the fixed row a sentinel was waiting for, and clearing it then would leave the pass counted nowhere.
 */
async function clearSentinels({
  client,
  counts,
  home,
  orchestrationDir,
  tally,
}: {
  client: StoreClient | undefined;
  counts: CodexLegCounts;
  home: string;
  orchestrationDir: string;
  tally: LegTally;
}): Promise<void> {
  if (client === undefined || counts.writeFailed) {
    return;
  }
  const cleared = await clearStaleSentinels({ client, home, keep: [...counts.sentinels] });
  if (cleared.isErr()) {
    tally.refused.push(FleetImportErrors.legWriteFailed({ path: orchestrationDir, reason: cleared.error.message }));
    return;
  }
  counts.cleared += cleared.value;
}

/**
 * Retire every byte-less row whose legacy directory this home's tree does not hold (`../../../store/fleet/
 * codexPassSourceGone.ts`), AFTER the fill, so a row whose directory came back is filled rather than retired. Skipped
 * on a dry run and after a failed write, for the same reason the sentinel clear is: the failed batch may hold the
 * fill a row was waiting for. With `--expect-retired`, a count other than the operator's retires none and refuses the
 * leg, naming both numbers.
 */
async function retireGone({
  client,
  counts,
  expectRetired,
  home,
  orchestrationDir,
  tally,
}: {
  client: StoreClient | undefined;
  counts: CodexLegCounts;
  expectRetired: number | undefined;
  home: string;
  orchestrationDir: string;
  tally: LegTally;
}): Promise<void> {
  if (client === undefined || counts.writeFailed) {
    return;
  }
  const judgedAtIso = new Date().toISOString();
  const outcome = await retireSourceGone({
    client,
    expected: expectRetired,
    home,
    judgedAtIso,
    present: [...counts.present],
  });
  if (outcome.isErr()) {
    tally.refused.push(FleetImportErrors.legWriteFailed({ path: orchestrationDir, reason: outcome.error.message }));
    return;
  }
  if (outcome.value.kind === "mismatch") {
    const { expected, found } = outcome.value;
    const reason = `${EXPECT_RETIRED_FLAG} ${String(expected)}, but ${String(found)} byte-less pass row(s) have no legacy directory; nothing was retired`;
    tally.refused.push(FleetImportErrors.legWriteFailed({ path: orchestrationDir, reason }));
    return;
  }
  counts.retired += outcome.value.retired;
}

/** The leg's notes: directories skipped, sentinels held and cleared, rows filled and retired, and NULs replaced. */
function codexLegNotes({ counts }: { counts: CodexLegCounts }): string[] {
  const notes: string[] = [];
  if (counts.notPassIds > 0) {
    notes.push(
      `${String(counts.notPassIds)} unfinished director(ies) not named by a pass id (a UUID) skipped and left in place, imported nowhere`,
    );
  }
  if (counts.sentinels.size > 0) {
    notes.push(
      `${String(counts.sentinels.size)} finished pass(es) whose record will not project, or whose directory is not named by a pass id, held as unreadable sentinel rows, which every witness read refuses on until the legacy record is fixed or removed and the import rerun`,
    );
  }
  if (counts.cleared > 0) {
    notes.push(`${String(counts.cleared)} unreadable sentinel row(s) cleared, their legacy directory fixed or gone`);
  }
  if (counts.unpublished > 0) {
    notes.push(
      `${String(counts.unpublished)} pass director(ies) with no artifact.md, a pass that never finished publishing, skipped and left in place`,
    );
  }
  if (counts.filled > 0) {
    notes.push(
      `${String(counts.filled)} pass(es) stored without exact bytes, or as an unreadable sentinel, filled from their files`,
    );
  }
  if (counts.retired > 0) {
    notes.push(
      `${String(counts.retired)} byte-less pass row(s) whose state:orchestration/ directory is gone retired as source-gone; every scan skips them, as main never counted a removed directory`,
    );
  }
  if (counts.passesWithNul > 0) {
    notes.push(
      `${String(counts.nulsReplaced)} NUL(s) in ${String(counts.passesWithNul)} pass(es) stored as U+FFFD in the searchable columns, which neither Postgres text nor jsonb can hold; the exact bytes keep them`,
    );
  }
  if (counts.dry) {
    notes.push("a dry run retires no byte-less pass row: judging one reads the store, which a dry run never opens");
  }
  return notes;
}

/**
 * Project every Codex pass directory and write the rows.
 *
 * `.scratch` siblings are skipped by name, which is what keeps the 16 GB out — see `./codexPassDirs.ts`.
 *
 * @param client the open connection, or `undefined` on a dry run
 * @param home the importing home, stamped on each sentinel so only this home's import ever clears it
 * @param orchestrationDir where the pass directories live
 * @returns what this leg did
 */
export async function runCodexLeg({
  client,
  expectRetired,
  home,
  orchestrationDir,
}: {
  client: StoreClient | undefined;
  expectRetired: number | undefined;
  home: string;
  orchestrationDir: string;
}): Promise<LegOutcome> {
  const tally = newTally();
  const counts: CodexLegCounts = {
    cleared: 0,
    dry: client === undefined,
    filled: 0,
    notPassIds: 0,
    nulsReplaced: 0,
    passesWithNul: 0,
    present: new Set(),
    retired: 0,
    sentinels: new Set(),
    unpublished: 0,
    writeFailed: false,
  };
  if (!existsSync(orchestrationDir)) {
    tally.absentSource = orchestrationDir;
    await clearSentinels({ client, counts, home, orchestrationDir, tally });
    // No tree means this home never held passes, not that every byte-less row's source is gone: retire nothing.
    if (expectRetired !== undefined) {
      const reason = `${EXPECT_RETIRED_FLAG} ${String(expectRetired)}, but there is no legacy tree to judge against; nothing was retired`;
      tally.refused.push(FleetImportErrors.legWriteFailed({ path: orchestrationDir, reason }));
    }
    return withNotes({ counts, outcome: outcomeOf({ leg: "codex", tally }) });
  }
  const pending: NewCodexPassRecord[] = [];
  for (const id of presentPassIds({ orchestrationDir })) {
    counts.present.add(id);
  }
  for (const dir of codexPassDirs({ orchestrationDir })) {
    readPassDir({ counts, dir, home, pending, tally });
    if (pending.length >= FLUSH_ROWS) {
      await flushCodexRows({ client, counts, orchestrationDir, pending, tally });
    }
  }
  await flushCodexRows({ client, counts, orchestrationDir, pending, tally });
  await clearSentinels({ client, counts, home, orchestrationDir, tally });
  await retireGone({ client, counts, expectRetired, home, orchestrationDir, tally });
  return withNotes({ counts, outcome: outcomeOf({ leg: "codex", tally }) });
}

/**
 * Every pass id this tree holds a directory for, read off a RAW listing rather than the importable-directory list: a
 * directory without `record.json` or `artifact.md` still proves its pass was here, so its row is never retired. A file,
 * a `.scratch` sibling and a name that is no UUID are not pass directories. Lowercased, as Postgres prints a uuid.
 *
 * @param orchestrationDir the legacy tree, which the caller has seen exists
 * @returns the ids present
 */
function presentPassIds({ orchestrationDir }: { orchestrationDir: string }): string[] {
  return readdirSync(orchestrationDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isStoredPassIdShape({ artifactId: entry.name }))
    .map((entry) => entry.name.toLowerCase());
}

/** The leg's outcome with its notes, when it has any. */
function withNotes({ counts, outcome }: { counts: CodexLegCounts; outcome: LegOutcome }): LegOutcome {
  const notes = codexLegNotes({ counts });
  if (notes.length === 0) {
    return outcome;
  }
  return { ...outcome, notes };
}
