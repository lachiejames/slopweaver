/**
 * The `codex` leg of `store import-fleet`: every pass directory under the pre-store tree, read byte for byte into
 * `codex_pass`. A row already carrying its bytes is left alone, one carrying none has them filled, and one whose
 * stored bytes differ from the files is named and overwritten on neither side (`importCodexPasses`).
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { isStoredPassIdShape } from "../../../codex/ledgerStore.js";
import type { StoreClient } from "../../../store/client.js";
import { projectCodexPass } from "../../../store/fleet/codexPass.js";
import { importCodexPasses } from "../../../store/fleet/codexPassImport.js";
import { FleetImportErrors } from "../../../store/fleet/errors.js";
import type { NewCodexPassRecord } from "../../../store/schema/runs.js";
import { codexPassDirs, readBytesIfPresent } from "./codexPassDirs.js";
import { FLUSH_ROWS, type LegOutcome, type LegTally, newTally, outcomeOf } from "./importFleetCore.js";

/** What the leg counts beyond the shared tally, for its notes. */
interface CodexLegCounts {
  filled: number;
  notPassIds: number;
  nulsReplaced: number;
  passesWithNul: number;
  unpublished: number;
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
    return;
  }
  tally.written += imported.value.written;
  counts.filled += imported.value.filled;
  for (const { id, columns } of imported.value.diverged) {
    tally.refused.push(FleetImportErrors.codexPassDiverged({ columns, id, path: join(orchestrationDir, id) }));
  }
}

/**
 * Read one pass directory into a pending row, or a refusal on the tally.
 *
 * The exact bytes travel beside the decoded text: every gate reads the bytes, and the text is only what the
 * searchable columns are projected from. A directory not named by a pass id is skipped and counted before it is
 * read: `codex_pass.id` is a UUID, so one such row would fail the whole batch it rode in. So is one with no
 * `artifact.md`: the artifact was published last, so its absence is a pass that never finished, which main's
 * ledger never counted and which must not become witness evidence by being imported.
 */
function readPassDir({
  counts,
  dir,
  pending,
  tally,
}: {
  counts: CodexLegCounts;
  dir: string;
  pending: NewCodexPassRecord[];
  tally: LegTally;
}): void {
  if (!isStoredPassIdShape({ artifactId: basename(dir) })) {
    counts.notPassIds += 1;
    return;
  }
  const artifactBytes = readBytesIfPresent({ path: join(dir, "artifact.md") });
  if (artifactBytes === null) {
    counts.unpublished += 1;
    return;
  }
  const recordBytes = readFileSync(join(dir, "record.json"));
  const projected = projectCodexPass({
    artifactText: artifactBytes.toString("utf8"),
    id: basename(dir),
    path: dir,
    recordText: recordBytes.toString("utf8"),
  });
  if (projected.isErr()) {
    tally.refused.push(projected.error);
    return;
  }
  tally.projected += 1;
  pending.push({ ...projected.value.row, artifactBytes, recordBytes });
  if (projected.value.nulsReplaced > 0) {
    counts.nulsReplaced += projected.value.nulsReplaced;
    counts.passesWithNul += 1;
  }
}

/** The leg's notes: directories skipped, rows filled, and NULs the searchable columns could not hold. */
function codexLegNotes({ counts }: { counts: CodexLegCounts }): string[] {
  const notes: string[] = [];
  if (counts.notPassIds > 0) {
    notes.push(
      `${String(counts.notPassIds)} director(ies) not named by a pass id (a UUID) skipped and left in place, imported nowhere`,
    );
  }
  if (counts.unpublished > 0) {
    notes.push(
      `${String(counts.unpublished)} pass director(ies) with no artifact.md, a pass that never finished publishing, skipped and left in place`,
    );
  }
  if (counts.filled > 0) {
    notes.push(
      `${String(counts.filled)} pass(es) imported before exact bytes were kept had them filled from their files`,
    );
  }
  if (counts.passesWithNul > 0) {
    notes.push(
      `${String(counts.nulsReplaced)} NUL(s) in ${String(counts.passesWithNul)} pass(es) stored as U+FFFD in the searchable columns, which neither Postgres text nor jsonb can hold; the exact bytes keep them`,
    );
  }
  return notes;
}

/**
 * Project every Codex pass directory and write the rows.
 *
 * `.scratch` siblings are skipped by name, which is what keeps the 16 GB out — see `./codexPassDirs.ts`.
 *
 * @param client the open connection, or `undefined` on a dry run
 * @param orchestrationDir where the pass directories live
 * @returns what this leg did
 */
export async function runCodexLeg({
  client,
  orchestrationDir,
}: {
  client: StoreClient | undefined;
  orchestrationDir: string;
}): Promise<LegOutcome> {
  const tally = newTally();
  if (!existsSync(orchestrationDir)) {
    tally.absentSource = orchestrationDir;
    return outcomeOf({ leg: "codex", tally });
  }
  const pending: NewCodexPassRecord[] = [];
  const counts: CodexLegCounts = { filled: 0, notPassIds: 0, nulsReplaced: 0, passesWithNul: 0, unpublished: 0 };
  for (const dir of codexPassDirs({ orchestrationDir })) {
    readPassDir({ counts, dir, pending, tally });
    if (pending.length >= FLUSH_ROWS) {
      await flushCodexRows({ client, counts, orchestrationDir, pending, tally });
    }
  }
  await flushCodexRows({ client, counts, orchestrationDir, pending, tally });
  const outcome = outcomeOf({ leg: "codex", tally });
  const notes = codexLegNotes({ counts });
  if (notes.length === 0) {
    return outcome;
  }
  return { ...outcome, notes };
}
