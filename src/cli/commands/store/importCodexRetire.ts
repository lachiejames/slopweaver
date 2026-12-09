/**
 * The `codex` import leg's RETIREMENT half: judging each byte-less `codex_pass` row against the tree it read, and
 * stamping one whose directory is gone (`../../../store/fleet/codexPassSourceGone.ts`). Split from `./importCodexLeg.ts`,
 * which projects and fills directories; this file decides what a directory's ABSENCE means.
 *
 * Two steps: the raw presence snapshot, then the stamp, in one transaction that counts and stamps the same snapshot.
 * A run given `--expect-retired` is RETIRE-ONLY, so the leg fills nothing beside it: that transaction is the run's
 * only write, and a wrong or shifting count leaves the store exactly as it was.
 */
import { readdirSync } from "node:fs";

import { isStoredPassIdShape } from "../../../codex/ledgerStore.js";
import type { StoreClient } from "../../../store/client.js";
import { retireSourceGone } from "../../../store/fleet/codexPassImport.js";
import { FleetImportErrors } from "../../../store/fleet/errors.js";
import type { LegTally } from "./importFleetCore.js";
import { EXPECT_RETIRED_FLAG } from "./importFleetUsage.js";

/**
 * Every pass id this tree holds a directory for, read off a RAW listing rather than the importable-directory list: a
 * directory without `record.json` or `artifact.md` still proves its pass was here, so its row is never retired. A file,
 * a `.scratch` sibling and a name that is no UUID are not pass directories. Lowercased, as Postgres prints a uuid.
 *
 * @param orchestrationDir the legacy tree, which the caller has seen exists
 * @returns the ids present
 */
export function presentPassIds({ orchestrationDir }: { orchestrationDir: string }): string[] {
  return readdirSync(orchestrationDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isStoredPassIdShape({ artifactId: entry.name }))
    .map((entry) => entry.name.toLowerCase());
}

/**
 * The refusal for an expected count over a home with no legacy tree: no tree means this home never held passes, not
 * that every byte-less row's source is gone, so nothing is judged and nothing is written.
 *
 * @param expectRetired the operator's count
 * @returns the refusal reason
 */
export function absentTreeRefusal({ expectRetired }: { expectRetired: number }): string {
  return `${EXPECT_RETIRED_FLAG} ${String(expectRetired)}, but there is no legacy tree to judge against; nothing was written`;
}

/**
 * Stamp every byte-less row whose legacy directory this home's tree does not hold. An ordinary run calls this AFTER
 * the fill, so a row whose directory came back is filled rather than retired, and skips it on a dry run or after a
 * failed write, which may hold the fill a row was waiting for. A retire-only run calls it alone. A count other than
 * the operator's retires none and refuses the leg, naming both numbers.
 *
 * @param client the open connection
 * @param expectRetired the operator's count, or `undefined` when none was named
 * @param home the importing home, recorded in each stamp
 * @param orchestrationDir the legacy tree, named in a refusal
 * @param present the pass ids the tree holds a directory for
 * @param tally the leg's tally, which takes any refusal
 * @returns how many rows were retired
 */
export async function retireGone({
  client,
  expectRetired,
  home,
  orchestrationDir,
  present,
  tally,
}: {
  client: StoreClient;
  expectRetired: number | undefined;
  home: string;
  orchestrationDir: string;
  present: readonly string[];
  tally: LegTally;
}): Promise<number> {
  const outcome = await retireSourceGone({
    client,
    expected: expectRetired,
    home,
    judgedAtIso: new Date().toISOString(),
    present,
  });
  if (outcome.isErr()) {
    tally.refused.push(FleetImportErrors.legWriteFailed({ path: orchestrationDir, reason: outcome.error.message }));
    return 0;
  }
  if (outcome.value.kind === "mismatch") {
    const { expected, found } = outcome.value;
    const reason = `${EXPECT_RETIRED_FLAG} ${String(expected)}, but ${String(found)} byte-less pass row(s) have no legacy directory; nothing was written`;
    tally.refused.push(FleetImportErrors.legWriteFailed({ path: orchestrationDir, reason }));
    return 0;
  }
  return outcome.value.retired;
}
