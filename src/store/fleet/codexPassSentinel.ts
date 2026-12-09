/**
 * The row a finished legacy Codex pass becomes when its `record.json` will not project: an UNREADABLE sentinel.
 *
 * Main's ledger scanned `$SLOPWEAVER_HOME/orchestration/` and counted every finished pass (one with an `artifact.md`)
 * whose record would not parse as unreadable, and the baseline-bump witness read refuses a landing on any unreadable
 * record, because the one it cannot read may be the BROKEN review that bears on it. Moving the scan onto `codex_pass`
 * would lose that refusal for exactly the passes the import could not project, so the import writes one of these in
 * place of the row it could not build, and the scan counts every one as unreadable whatever its bytes say.
 *
 * The sentinel keeps the file's exact bytes, so a rerun over the same broken file changes nothing, and the import
 * replaces it with the real row once the file projects. It lives only as long as its legacy directory: a rerun of
 * the import deletes a sentinel whose directory is gone, as main stopped counting a directory once it was removed.
 * So an operator clears one by fixing or removing the legacy record and re-importing.
 *
 * A sentinel names the home whose legacy tree it stands for, and only an import from that home clears it. Several
 * homes may share one store, and the witness read counts every home's sentinel, so one home's import must never
 * erase the marker another home's broken record still needs.
 */
import { createHash } from "node:crypto";

import type { NewCodexPassRecord } from "../schema/runs.js";

/**
 * The `outcome` a sentinel row carries. A real record's outcome is its own `outcome.kind` (`answered`, `fatal`, …),
 * so this value marks the row as one the import could not read, never as a pass that ran.
 */
export const UNPROJECTABLE_PASS_OUTCOME = "unprojectable";

/**
 * A stable pass id for a legacy directory whose name is not one: `codex_pass.id` is a uuid, and a directory a
 * person renamed still has to count. The same name always maps to the same id, so a rerun finds its own sentinel.
 *
 * @param name the legacy directory's own name
 * @returns a uuid-shaped id derived from the name
 */
export function derivedPassId({ name }: { name: string }): string {
  const hex = createHash("sha256").update(`codex-legacy-pass-dir:${name}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The sentinel row for one finished legacy pass whose record will not project.
 *
 * @param home the home whose legacy tree holds the pass, so only that home's import clears the sentinel
 * @param id the pass id the row is stored under — the directory's name, or {@link derivedPassId} of it
 * @param reason why the record could not become a row, kept in `record` for whoever reads the row
 * @param recordBytes `record.json`'s exact bytes, kept so a rerun over the same file compares equal
 * @param artifactBytes `artifact.md`'s exact bytes, which make the pass a finished one
 * @param createdAt when the legacy artifact was last written, the nearest instant the pass itself offers
 * @returns the row an insert takes
 */
export function unprojectablePassRow({
  artifactBytes,
  createdAt,
  home,
  id,
  reason,
  recordBytes,
}: {
  artifactBytes: Buffer;
  createdAt: Date;
  home: string;
  id: string;
  reason: string;
  recordBytes: Buffer;
}): NewCodexPassRecord {
  return {
    artifact: null,
    artifactBytes,
    createdAt,
    id,
    outcome: UNPROJECTABLE_PASS_OUTCOME,
    record: { home, unprojectable: reason },
    recordBytes,
  };
}
