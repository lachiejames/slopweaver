/**
 * What `codex status` reads before it judges anything: the pass records, the Claude fallback receipts and the
 * register of retired passes, and the folds drawn from them. Split out of `./statusRun.ts` along the seam between
 * READING the evidence and rendering or enforcing it, so each source's failure is one place.
 */

import { readBranchEvidence } from "../../../codex/branchContinuityGit.js";
import { worktreeDiffsForBranch } from "../../../codex/diffsNow.js";
import type { FallbackReceiptScan } from "../../../codex/fallbackDocuments.js";
import { fallbackLedgerEntries } from "../../../codex/fallbackPlan.js";
import type { FallbackRegisterPort } from "../../../codex/fallbackPort.js";
import { captureTreeFingerprint } from "../../../codex/gitDiff.js";
import { ledgerForBranch } from "../../../codex/ledger.js";
import type { LedgerScan } from "../../../codex/ledgerStore.js";
import { type OtherCheckoutPassSummary, otherCheckoutPassSummary } from "../../../codex/otherCheckoutPasses.js";
import type { CodexPassPort } from "../../../codex/passPort.js";
import type { Supersession } from "../../../codex/supersession.js";
import type { SupersessionPort } from "../../../codex/supersessionPort.js";
import { logger } from "../../../lib/logger.js";
import { EXIT_ERROR } from "../../exitCodes.js";

/**
 * Both scans a status read needs and the register of retired passes, or the exit code to stop on.
 *
 * The register is read BEFORE the report and before `--check`, so `SLOPWEAVER_ALLOW_UNREVIEWED` cannot wave
 * it through: a register that cannot be read leaves which passes are retired UNKNOWN, and both answers would
 * be guesses. Both scans come back as `branch` should see them: a pass a proven predecessor of it recorded is
 * shown under its name (`../../../codex/branchContinuityView.ts`), so the table and `--check` read a renamed
 * branch's passes exactly as the landing verbs do.
 *
 * @param branch the branch being reported
 * @param fallbackPort where the Claude fallback receipts are read; an outage stops the verb
 * @param home the Slopweaver home whose store holds every register read here
 * @param passPort where the Codex pass records are read; an outage stops the verb
 * @param repoRoot the checkout whose reflogs say which branches `branch` continues
 * @param supersessions the register of retired passes; an outage stops the verb
 * @returns the three readings, or `EXIT_ERROR` once the failing source has been logged
 */
export async function readStatusEvidence({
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
}): Promise<
  | {
      readonly scan: LedgerScan;
      readonly receipts: FallbackReceiptScan;
      readonly retired: ReadonlyMap<string, Supersession>;
    }
  | number
> {
  const scan = await passPort.scan({ home });
  if (scan.isErr()) {
    logger.error({ msg: `codex status: ${scan.error.message}` });
    return EXIT_ERROR;
  }
  const receipts = await fallbackPort.scan({ home });
  if (receipts.isErr()) {
    logger.error({ msg: `codex status: ${receipts.error.message}` });
    return EXIT_ERROR;
  }
  const retired = await supersessions.read({ home });
  if (retired.isErr()) {
    logger.error({ msg: `codex status: ${retired.error.message}` });
    return EXIT_ERROR;
  }
  const evidence = readBranchEvidence({ branch, cwd: repoRoot, receipts: receipts.value, scan: scan.value });
  if (evidence.isErr()) {
    logger.error({ msg: `codex status: ${evidence.error.message}` });
    return EXIT_ERROR;
  }
  return { ...evidence.value, retired: retired.value };
}

/** What {@link readStatusEvidence} hands back when every source read. */
export type StatusEvidence = Exclude<Awaited<ReturnType<typeof readStatusEvidence>>, number>;

/**
 * The tree fingerprint and the branch ledger the report folds from the read evidence — the SAME fold the landing
 * verbs read (`../../../codex/landingGateRun.ts`): a Claude fallback receipt is a review or plan row here exactly as
 * it is there, so `codex status` never reports a floor `github enqueue` would then refuse.
 *
 * @param branch the branch being reported
 * @param evidence the readings the fold runs over
 * @param repoRoot the checkout whose tree and worktree diffs are read now
 * @returns the ledger, and the tree fingerprint it was judged against (absent when it could not be captured)
 */
export function foldStatusLedger({
  branch,
  evidence,
  repoRoot,
}: {
  branch: string;
  evidence: StatusEvidence;
  repoRoot: string;
}): { ledger: ReturnType<typeof ledgerForBranch>; now: Parameters<typeof ledgerForBranch>[0]["now"] } {
  const { receipts, retired, scan } = evidence;
  const captured = captureTreeFingerprint({ cwd: repoRoot });
  const now = captured.isOk() ? captured.value : undefined;
  const ledger = ledgerForBranch({
    branch,
    diffsNow: worktreeDiffsForBranch({ branch, records: scan.records, repoRoot }),
    fallbackEntries: fallbackLedgerEntries({ branch, now, repoRoot, scan: receipts }),
    now,
    records: scan.records,
    repoRoot,
    supersessions: retired,
  });
  return { ledger, now };
}

/**
 * Where else the branch's passes sit. Advisory only: the table stays this checkout's, and the line says where else
 * the branch's rows are.
 *
 * @param branch the branch being reported
 * @param evidence the readings the summary is drawn from
 * @param repoRoot this checkout, which the summary leaves out
 * @returns the other checkouts' pass summary
 */
export function otherCheckoutsOf({
  branch,
  evidence,
  repoRoot,
}: {
  branch: string;
  evidence: StatusEvidence;
  repoRoot: string;
}): OtherCheckoutPassSummary {
  return otherCheckoutPassSummary({
    branch,
    fallbackScan: evidence.receipts,
    ownRoot: repoRoot,
    records: evidence.scan.records,
    supersessions: evidence.retired,
  });
}
