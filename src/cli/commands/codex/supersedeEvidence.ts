/**
 * What `codex supersede` judges: the pass records, the fallback receipts and the supersession register, with the
 * two scans shown as the judged branch's readers see them. Split from `./supersedeRun.ts` along the seam between
 * READING the evidence and JUDGING a retirement over it.
 *
 * The scans go through branch continuity (`../../../codex/branchContinuityGit.ts`) exactly as `codex status`
 * (`./statusEvidence.ts`), the review cap (`./branchLedgerRead.ts`) and the landing floor fold them. MEASURED:
 * without it, a branch cut from the one a no-tree record was retired on carried the replacement those readers
 * honour, while this verb read the row as one that "does not retire it on this branch", and one row per record
 * left nothing to do.
 */

import { err, ok, type Result } from "#lib/result.js";
import { readBranchEvidence } from "../../../codex/branchContinuityGit.js";
import type { FallbackReceiptScan } from "../../../codex/fallbackDocuments.js";
import type { FallbackRegisterPort } from "../../../codex/fallbackPort.js";
import type { LedgerScan } from "../../../codex/ledgerStore.js";
import type { CodexPassPort } from "../../../codex/passPort.js";
import type { Supersession } from "../../../codex/supersession.js";
import type { SupersessionPort } from "../../../codex/supersessionPort.js";

/** The three readings the guard judges, the scans already shown under the judged branch's name. */
export interface SupersedeEvidence {
  readonly scan: LedgerScan;
  readonly receipts: FallbackReceiptScan;
  readonly retired: ReadonlyMap<string, Supersession>;
}

/**
 * Read every piece of evidence the guard judges, as the judged branch's readers see it.
 *
 * The register fails closed: what is already retired decides whether this retirement is a second one, so a
 * register that cannot be read refuses rather than reading as empty. A continuity that cannot be read refuses
 * too, as it does for every other reader of the fold.
 *
 * @param branch the branch the retirement is judged for
 * @param home the state home every source lives under
 * @param passPort where the Codex pass records are read
 * @param repoRoot the checkout whose reflogs prove which branches `branch` continues
 * @param supersessions the register's port
 * @returns the three readings, or the sentence naming the one that failed
 */
export async function readSupersedeEvidence({
  branch,
  fallbackPort,
  home,
  passPort,
  repoRoot,
  supersessions,
}: {
  branch: string;
  fallbackPort: FallbackRegisterPort;
  home: string;
  passPort: CodexPassPort;
  repoRoot: string;
  supersessions: SupersessionPort;
}): Promise<Result<SupersedeEvidence, string>> {
  const scan = await passPort.scan({ home });
  if (scan.isErr()) {
    return err(scan.error.message);
  }
  const receipts = await fallbackPort.scan({ home });
  if (receipts.isErr()) {
    return err(receipts.error.message);
  }
  const retired = await supersessions.read({ home });
  if (retired.isErr()) {
    return err(retired.error.message);
  }
  const viewed = readBranchEvidence({ branch, cwd: repoRoot, receipts: receipts.value, scan: scan.value });
  if (viewed.isErr()) {
    return err(viewed.error.message);
  }
  return ok({ ...viewed.value, retired: retired.value });
}
