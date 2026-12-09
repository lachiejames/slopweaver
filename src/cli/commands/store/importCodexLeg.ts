/**
 * The `codex` leg of `store import-fleet`: every pass directory under the pre-store tree, read byte for byte into
 * `codex_pass`. A row already carrying its bytes is left alone, one carrying none has them filled, and one whose
 * stored bytes differ from the files is named and overwritten on neither side (`importCodexPasses`). A finished pass
 * whose record will not project is refused by id AND stored as an unreadable sentinel, so the scan keeps counting it
 * the way main's filesystem scan did (`../../../store/fleet/codexPassSentinel.ts`).
 *
 * A byte-less row whose directory is gone is judged after the fill, by `./importCodexRetire.ts`; a run given
 * `--expect-retired` does only that judging and fills nothing.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

import { isStoredPassIdShape } from "../../../codex/ledgerStore.js";
import type { StoreClient } from "../../../store/client.js";
import { projectCodexPass } from "../../../store/fleet/codexPass.js";
import { clearStaleSentinels, importCodexPasses } from "../../../store/fleet/codexPassImport.js";
import { derivedPassId, unprojectablePassRow } from "../../../store/fleet/codexPassSentinel.js";
import { FleetImportErrors } from "../../../store/fleet/errors.js";
import type { NewCodexPassRecord } from "../../../store/schema/runs.js";
import { codexPassDirs, readBytesIfPresent } from "./codexPassDirs.js";
import { absentTreeRefusal, presentPassIds, retireGone } from "./importCodexRetire.js";
import { FLUSH_ROWS, type LegOutcome, type LegTally, newTally, outcomeOf } from "./importFleetCore.js";

/** What the leg counts beyond the shared tally, for its notes. */
interface CodexLegCounts {
  /** Pass ids this home's tree holds a directory for, finished or not: the rows a retirement leaves alone. */
  readonly present: Set<string>;
  /** Byte-less rows retired as source-gone, their legacy directory gone. */
  retired: number;
  /** Whether this run opened no store, so it judged no byte-less row. */
  readonly dry: boolean;
  /** Whether `--expect-retired` made this run retire-only, so it filled nothing. */
  retireOnly: boolean;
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

/** A fresh set of the leg's counts, all zero and empty. */
function newCodexLegCounts({ dry }: { dry: boolean }): CodexLegCounts {
  return {
    cleared: 0,
    dry,
    filled: 0,
    notPassIds: 0,
    nulsReplaced: 0,
    passesWithNul: 0,
    present: new Set(),
    retired: 0,
    retireOnly: false,
    sentinels: new Set(),
    unpublished: 0,
    writeFailed: false,
  };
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
  if (counts.retireOnly) {
    notes.push("--expect-retired made this run retire-only: it filled nothing, which a run without the flag does");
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
 * @param expectRetired the operator's count of rows to retire, which makes the run retire-only, or `undefined`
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
  const counts = newCodexLegCounts({ dry: client === undefined });
  if (!existsSync(orchestrationDir)) {
    tally.absentSource = orchestrationDir;
    // With an expected count, write nothing at all, the sentinel clear included.
    if (expectRetired !== undefined) {
      const reason = absentTreeRefusal({ expectRetired });
      tally.refused.push(FleetImportErrors.legWriteFailed({ path: orchestrationDir, reason }));
      return withNotes({ counts, outcome: outcomeOf({ leg: "codex", tally }) });
    }
    await clearSentinels({ client, counts, home, orchestrationDir, tally });
    return withNotes({ counts, outcome: outcomeOf({ leg: "codex", tally }) });
  }
  const pending: NewCodexPassRecord[] = [];
  for (const id of presentPassIds({ orchestrationDir })) {
    counts.present.add(id);
  }
  // An expected count makes the run RETIRE-ONLY: one transaction counts and stamps exactly that set, or nothing, and
  // no fill or sentinel clear runs beside it, so a wrong or shifting count can never leave a partial write.
  if (expectRetired !== undefined) {
    counts.retireOnly = true;
    if (client !== undefined) {
      const present = [...counts.present];
      counts.retired += await retireGone({ client, expectRetired, home, orchestrationDir, present, tally });
    }
    return withNotes({ counts, outcome: outcomeOf({ leg: "codex", tally }) });
  }
  for (const dir of codexPassDirs({ orchestrationDir })) {
    readPassDir({ counts, dir, home, pending, tally });
    if (pending.length >= FLUSH_ROWS) {
      await flushCodexRows({ client, counts, orchestrationDir, pending, tally });
    }
  }
  await flushCodexRows({ client, counts, orchestrationDir, pending, tally });
  await clearSentinels({ client, counts, home, orchestrationDir, tally });
  if (client !== undefined && !counts.writeFailed) {
    counts.retired += await retireGone({
      client,
      expectRetired: undefined,
      home,
      orchestrationDir,
      present: [...counts.present],
      tally,
    });
  }
  return withNotes({ counts, outcome: outcomeOf({ leg: "codex", tally }) });
}

/** The leg's outcome with its notes, when it has any. */
function withNotes({ counts, outcome }: { counts: CodexLegCounts; outcome: LegOutcome }): LegOutcome {
  const notes = codexLegNotes({ counts });
  if (notes.length === 0) {
    return outcome;
  }
  return { ...outcome, notes };
}
