/**
 * The past-the-cap refusal — the CLI shell's half of the two-pass cap, whose pure decision is
 * `../../../codex/reviewPassCap.ts`.
 *
 * Asked by BOTH ways a review can be taken, before anything is spent: `codex review` before its fan-out reads a
 * fleet, and `codex review-fallback prepare` before it writes a request that would send a visible Claude
 * session to review the diff. The cap is on review, never on a provider, so the two read one fold — Codex rows
 * and Claude fallback receipts together, through `./branchLedgerRead.ts`, the fold `codex status` and the
 * landing floor read.
 *
 * The caller names the review's LANE, and the count is that lane's alone (`../../../codex/reviewLane.ts`):
 * `codex review` learns it from `./reviewLaneRead.ts` before asking here, and a fallback review is always
 * general. A witness is announced and refused in its own words, never as a general pass.
 *
 * ## A fold it cannot read refuses, as the landing floor does
 *
 * Unlike the duplicate gate (`../../../codex/passAdmission.ts`), which lets a pass run on an unreadable record,
 * this one fails closed. An unreadable fold cannot say this diff is within the cap. Refusing costs nothing a
 * fail-open would have bought: `../../../codex/landingGateRun.ts` reads the same three sources and refuses to land
 * on any one it cannot read, so a review run then could not land the change either.
 * `SLOPWEAVER_ALLOW_CODEX_REVIEW_PASS_CAP=1` runs it anyway, and says so — that unreadable fold is the ONLY thing the
 * hatch opens.
 *
 * The one thing that admits a review over an unreadable fold without the hatch is the pinned supervisor's extension
 * for THIS diff (below), read before the fold's failure is judged: it approves the diff whatever pass it would be,
 * so the fold's count is not needed. The admitted line names no pass number, because none could be counted, and
 * claims nothing about landing, whose floor still refuses until the fold reads. With no such row the refusal carries
 * the register's note, so a damaged register reads as a possibly missed approval rather than as none, and prints the
 * diff's full sha256, so a seat can name it to the pinned supervisor for `codex extend --diff`.
 *
 * ## One pass past the cap on a material rebase
 *
 * With exactly the lane's cap spent, a new diff whose base moved, whose edit changed with that movement removed,
 * and whose head does not descend from pass two's is admitted as the next pass, and the admitted line says so
 * (`../../../codex/reviewPassCap.ts` holds the rule and its residue). The diff's patch identity is computed from
 * the bytes about to be reviewed (`./reviewCapRebase.ts`); git is asked the one ancestry question only when every recorded fact
 * already holds. A refusal names which fact failed, so an identical patch after a rebase reads as exactly that.
 *
 * ## Past that: the pinned supervisor's extension, never the owner's card
 *
 * Any other pass past the cap is a supervisor-approved extension, and reaches the owner only when the approach itself
 * carries a big trade-off. A diff past the cap runs only when the pinned supervisor recorded `codex extend` for
 * THAT diff, in this lane, on this branch of this repository (`../../../codex/passExtension.ts`), and the row's
 * grantor is the session holding the pin in this same home; the refusal prints the diff's full sha256 so a seat
 * can name it in its one line to the supervisor, and the admitted line names the row it ran on, by id. The
 * register is read fail-SAFE (`./reviewCapApproval.ts`): a row that will not decode, a register that will not read, a pin that is absent or
 * will not read, or a row whose grantor does not hold the pin approves nothing — that only ever refuses a pass a
 * row would have allowed — and the refusal says so. A grant made under one chair stops approving once the pin
 * moves, and the successor grants again. Past the cap is a HOLD: no variable opens it.
 *
 * ## What it does not close
 *
 * The check is a read before the spend with no lock, so two sessions starting reviews of two DIFFERENT new
 * diffs on one branch at the same instant can both see one pass and both run. A branch is one seat's, so that
 * is two seats on one branch, which the board already refuses; the residue is stated, not closed.
 */

import type { FallbackRegisterPort } from "../../../codex/fallbackPort.js";
import type { ReviewDiff } from "../../../codex/gitDiff.js";
import type { CodexPassExtension } from "../../../codex/passExtension.js";
import type { CodexPassPort } from "../../../codex/passPort.js";
import type { ReviewLane } from "../../../codex/reviewLane.js";
import { type CapRefusal, LANE_PASS_CAP, reviewCapDecision } from "../../../codex/reviewPassCap.js";
import type { SupersessionPort } from "../../../codex/supersessionPort.js";
import { hatchFor } from "../../../hatch/lookup.js";
import { hatchRefusalLines } from "../../../hatch/render.js";
import { logger } from "../../../lib/logger.js";
import { readBranchLedger } from "./branchLedgerRead.js";
import { type DiffApproval, readApproval } from "./reviewCapApproval.js";
import { ancestryIn, candidatePatchOf, MATERIAL_REBASE_ADMISSION, REBASE_REFUSAL } from "./reviewCapRebase.js";

/** The break-glass variable that runs a review past its cap anyway — named in the refusal, asserted by its test. */
export const ALLOW_CODEX_REVIEW_PASS_CAP_ENV = "SLOPWEAVER_ALLOW_CODEX_REVIEW_PASS_CAP";

/** What the cap says about one review about to run: whether it is refused, and the lines to print on stderr. */
export interface ReviewCapVerdict {
  readonly refused: boolean;
  readonly lines: readonly string[];
}

/** The leading digits of a sha256, enough for a reader to tell two diffs apart. */
const SHORT = 12;

/** What one pass in each lane is called, so a witness is never announced as a general pass. */
const PASS_NOUN: Readonly<Record<ReviewLane, string>> = {
  "baseline-bump-witness": "baseline-bump witness pass",
  general: "review pass",
};

/**
 * Whether a review of this diff would be past its lane's cap on its branch with no extension approving it.
 *
 * @param lane the lane admission put the review in (`./reviewLaneRead.ts`); a fallback review is always general
 * @param branch the branch the diff's tree was captured on — `null` on a detached HEAD and `undefined` when the
 *   checkout moved mid-capture; either way the review lands on no branch's count, so nothing is refused
 * @param diff the frozen diff about to be reviewed — its bytes, merge base and head, which the material-rebase rule
 *   reads — and the checkout it came from
 * @param env the environment {@link ALLOW_CODEX_REVIEW_PASS_CAP_ENV} is read from — `process.env` in the verbs
 * @param fallbackPort where the Claude fallback receipts are read — they spend the same two passes
 * @param home the state home holding the pass records and the supervisor-approved extensions
 * @param passPort where the Codex pass records are read — each one spends a pass
 * @param supersessions the register of retired passes, read with the fold (a retirement spends no pass back)
 * @param verb the verb asking, so every line it prints names it
 * @returns refused with the four-line refusal, or allowed with the line saying which pass this is
 */
export async function reviewCapVerdict({
  branch,
  diff,
  env,
  fallbackPort,
  home,
  lane,
  passPort,
  supersessions,
  verb,
}: {
  branch: string | null | undefined;
  diff: Pick<ReviewDiff, "baseSha" | "headSha" | "repoRoot" | "sha256" | "text">;
  env: Readonly<Record<string, string | undefined>>;
  fallbackPort: FallbackRegisterPort;
  home: string;
  lane: ReviewLane;
  passPort: CodexPassPort;
  supersessions: SupersessionPort;
  verb: string;
}): Promise<ReviewCapVerdict> {
  if (branch == null) {
    return { lines: [], refused: false };
  }
  const ledgerRequest = { branch, fallbackPort, home, passPort, repoRoot: diff.repoRoot, supersessions };
  const ledger = await readBranchLedger(ledgerRequest);
  const hatchOpen = env[ALLOW_CODEX_REVIEW_PASS_CAP_ENV] === "1";
  // Read before the fold's failure is judged: an extension for THIS diff admits it whatever pass it would be.
  const approval = readApproval({ branch, diffSha256: diff.sha256, home, lane, repoRoot: diff.repoRoot });
  if (ledger.isErr()) {
    const reason = ledger.error.message;
    return unreadableFoldOutcome({ approval, branch, diffSha256: diff.sha256, hatchOpen, reason, verb });
  }
  return decidedVerdict({ approval, branch, diff, entries: ledger.value, lane, verb });
}

/** The verdict the cap decision gives once the branch's ledger folded cleanly. */
function decidedVerdict({
  approval,
  branch,
  diff,
  entries,
  lane,
  verb,
}: {
  approval: ReturnType<typeof readApproval>;
  branch: string;
  diff: Pick<ReviewDiff, "baseSha" | "headSha" | "repoRoot" | "sha256" | "text">;
  entries: Parameters<typeof reviewCapDecision>[0]["entries"];
  lane: ReviewLane;
  verb: string;
}): ReviewCapVerdict {
  const decision = reviewCapDecision({
    approvedPastCap: approval.row !== undefined,
    // Asked only once every recorded fact for a material rebase already holds: at most three git calls, never per row.
    ancestry: ancestryIn({ repoRoot: diff.repoRoot }),
    candidateDiffSha256: diff.sha256,
    candidatePatch: candidatePatchOf({ diff }),
    entries,
    lane,
  });
  if (decision.kind === "capped") {
    return pastCapVerdict({
      branch,
      diffSha256: diff.sha256,
      extensionNote: approval.note,
      lane,
      refusal: decision.refusal,
      reviewed: decision.reviewed,
      verb,
    });
  }
  return admittedVerdict({
    branch,
    lane,
    materialRebase: decision.materialRebase,
    pass: decision.pass,
    pastCap: decision.pastCap,
    row: approval.row,
    verb,
  });
}

/**
 * The one line an admitted review prints: which pass it is, and past the cap, the extension that approved it.
 *
 * @param materialRebase whether the material-rebase rule is what admitted it
 * @param pass the pass number this review takes on its branch's lane
 * @param pastCap whether that pass is beyond the lane's cap
 * @param row the extension approving this exact diff — absent past the cap for a diff already reviewed or a
 *   material rebase
 * @returns the allowed verdict carrying that line
 */
function admittedVerdict({
  branch,
  lane,
  materialRebase,
  pass,
  pastCap,
  row,
  verb,
}: {
  branch: string;
  lane: ReviewLane;
  materialRebase: boolean;
  pass: number;
  pastCap: boolean;
  row: CodexPassExtension | undefined;
  verb: string;
}): ReviewCapVerdict {
  const base = LANE_PASS_CAP[lane];
  if (!pastCap) {
    return { lines: [`${verb}: ${PASS_NOUN[lane]} ${String(pass)} of ${String(base)} on ${branch}`], refused: false };
  }
  const extendedBy = pastCapAdmission({ materialRebase, row });
  return {
    lines: [`${verb}: ${PASS_NOUN[lane]} ${String(pass)} on ${branch}, past its cap of ${String(base)}${extendedBy}`],
    refused: false,
  };
}

/** What admitted a pass past the cap, as the clause ending its admitted line. */
function pastCapAdmission({
  materialRebase,
  row,
}: {
  materialRebase: boolean;
  row: CodexPassExtension | undefined;
}): string {
  if (row !== undefined) {
    return `, extension ${row.id} by the pinned supervisor for run ${row.run}: ${row.reason}`;
  }
  if (materialRebase) {
    return MATERIAL_REBASE_ADMISSION;
  }
  return ", a diff already reviewed past the cap";
}

/**
 * The verdict over a fold that could not be read: admitted when an extension approves this exact diff, else the
 * unreadable-fold refusal carrying whatever of the register went unread.
 *
 * @param approval what the extension register says about this diff
 * @param diffSha256 the diff's full digest, which the refusal prints for the supervisor's `codex extend --diff`
 * @param reason why the fold could not be read
 * @returns the verdict and its lines
 */
function unreadableFoldOutcome({
  approval,
  branch,
  diffSha256,
  hatchOpen,
  reason,
  verb,
}: {
  approval: DiffApproval;
  branch: string;
  diffSha256: string;
  hatchOpen: boolean;
  reason: string;
  verb: string;
}): ReviewCapVerdict {
  if (approval.row !== undefined) {
    return approvedUnreadableFoldVerdict({ branch, reason, row: approval.row, verb });
  }
  return unreadableFoldVerdict({ branch, diffSha256, extensionNote: approval.note, hatchOpen, reason, verb });
}

/**
 * The verdict when the branch's fold could not be read but the pinned supervisor extended this exact diff: admitted,
 * with no pass number, since the fold that would count one went unread. It says nothing about landing, whose floor
 * refuses on the same unreadable read until it is repaired.
 *
 * @param reason why the fold could not be read
 * @param row the extension approving this exact diff
 * @returns the allowed verdict carrying that line
 */
function approvedUnreadableFoldVerdict({
  branch,
  reason,
  row,
  verb,
}: {
  branch: string;
  reason: string;
  row: CodexPassExtension;
  verb: string;
}): ReviewCapVerdict {
  return {
    lines: [
      `${verb}: which review pass this diff would be on ${branch} cannot be told (${reason}), and extension ` +
        `${row.id} by the pinned supervisor for run ${row.run} approves this exact diff past the cap: ${row.reason}`,
    ],
    refused: false,
  };
}

/**
 * The verdict when the branch's fold could not be read and no extension approves this diff: refused, since an
 * unreadable fold cannot say this diff is within the cap, unless the hatch runs it anyway.
 *
 * @param diffSha256 the diff's full digest, printed so a seat can name it to the supervisor for `codex extend --diff`
 * @param reason why the fold could not be read
 * @param extensionNote set when some of the extension register went unread, so an approval may have been missed
 * @returns the verdict and its lines
 */
function unreadableFoldVerdict({
  branch,
  diffSha256,
  extensionNote,
  hatchOpen,
  reason,
  verb,
}: {
  branch: string;
  diffSha256: string;
  extensionNote: string | undefined;
  hatchOpen: boolean;
  reason: string;
  verb: string;
}): ReviewCapVerdict {
  const unread = extensionNote === undefined ? "" : `; ${extensionNote}`;
  if (hatchOpen) {
    return {
      lines: [
        `${verb}: the two-pass review cap could not be checked (${reason}), and ${ALLOW_CODEX_REVIEW_PASS_CAP_ENV}=1 runs this review anyway — say why in the pull request`,
      ],
      refused: false,
    };
  }
  return {
    lines: hatchRefusalLines({
      detail:
        `which review pass this diff, ${diffSha256}, would be on ${branch} cannot be told, so it might be past the cap: ` +
        `${reason} — the landing floor refuses on the same read, so repair it first${unread}`,
      hatch: hatchFor({ id: "codex-review-pass-cap" }),
    }),
    refused: true,
  };
}

/**
 * The verdict on a review past its lane's cap that no extension approves: a HOLD. No variable opens it — a pass past
 * the cap is the pinned supervisor's to approve, so a hatch any session could set would be the self-grant the
 * extension exists to refuse — and the lines say so rather than leave the absence to read as a forgotten hatch.
 *
 * @internal exported so its test can pin the witness lane's refusal, which no fallback receipt can reach.
 * @param reviewed the diffs the lane's passes already reviewed, oldest first
 * @param extensionNote set when some of the register went unread, so an approval may have been missed
 * @param refusal which fact kept the material-rebase rule from admitting it
 * @returns the verdict and its lines
 */
export function pastCapVerdict({
  branch,
  diffSha256,
  extensionNote,
  lane,
  refusal,
  reviewed,
  verb,
}: {
  branch: string;
  diffSha256: string;
  extensionNote: string | undefined;
  lane: ReviewLane;
  refusal: CapRefusal;
  reviewed: readonly string[];
  verb: string;
}): ReviewCapVerdict {
  const base = String(LANE_PASS_CAP[lane]);
  const diffs = reviewed.map((digest) => `${digest.slice(0, SHORT)}…`).join(", ");
  const unread = extensionNote === undefined ? "" : ` (${extensionNote})`;
  return {
    lines: [
      `${verb}: PAST THE CAP — ${branch} has had ${String(reviewed.length)} ${PASS_NOUN[lane]}es (diffs ${diffs}) ` +
        `against a cap of ${base}, and no extension by the pinned supervisor approves this diff, ${diffSha256}${unread}.`,
      `Not a material-rebase pass either: ${REBASE_REFUSAL[refusal]}.`,
      `The way on: ${PAST_CAP_WAY_ON[lane]}.`,
      "This hold has no escape hatch: a pass past the cap is the pinned supervisor's to approve, and a variable any " +
        `session could set would be a seat granting itself one. ${ALLOW_CODEX_REVIEW_PASS_CAP_ENV} opens only a ` +
        "fold that cannot be read.",
    ],
    refused: true,
  };
}

/** The supervisor's way past the cap, which every lane's refusal names first. */
const SUPERVISOR_EXTENSION =
  "send the pinned supervisor one line naming the run, this diff and why; only it records " +
  "`slopweaver codex extend --run <slug> --diff <sha256> --lane";

/** What a capped lane's refusal tells the session to do next. */
const PAST_CAP_WAY_ON: Readonly<Record<ReviewLane, string>> = {
  "baseline-bump-witness":
    `${SUPERVISOR_EXTENSION} baseline-bump-witness --reason "<why>"\`, since baseline-bump-unwitnessed has no ` +
    "landing acknowledgement",
  general:
    `${SUPERVISOR_EXTENSION} general --reason "<why>"\`, or land it with every finding still standing ` +
    "acknowledged as codex-loop-incomplete with a --reason (`codex status --check` prints each one)",
};

/**
 * {@link reviewCapVerdict}, printed — the one call each review verb makes before it spends.
 *
 * @returns true when the review is refused and must not run
 */
export async function refusedByReviewCap(args: Parameters<typeof reviewCapVerdict>[0]): Promise<boolean> {
  const verdict = await reviewCapVerdict(args);
  for (const line of verdict.lines) {
    if (verdict.refused) {
      logger.error({ msg: line });
    } else {
      logger.info({ msg: line });
    }
  }
  return verdict.refused;
}
