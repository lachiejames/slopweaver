/**
 * The pinned supervisor's extension for one diff, read for the review cap (`./reviewCapGate.ts`): the register, the
 * pin its grantor must hold, and the repository the row must name. Every read here is fail-SAFE — whatever cannot be
 * read approves nothing, and the note says so for the gate's refusal to carry.
 */

import { resolveGitCommonDir } from "../../../codex/gitDiff.js";
import { approvalFor, type CodexPassExtension } from "../../../codex/passExtension.js";
import { readPassExtensions } from "../../../codex/passExtensionStore.js";
import type { ReviewLane } from "../../../codex/reviewLane.js";
import { isRegisteredSupervisor, supervisorPinLabel } from "../../../sessions/supervisorPin.js";
import { readSupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";

/** The extension approving one diff, if any, and a sentence when some of the register went unread. */
export interface DiffApproval {
  readonly row: CodexPassExtension | undefined;
  /** Set when the register or the repository could not be fully read, so an approval may have been missed. */
  readonly note: string | undefined;
}

/**
 * Read the supervisor-approved extension for this exact diff in one lane on one branch of the diff's repository.
 *
 * Fail-safe: whatever cannot be read approves nothing, and the note says so for the refusal to carry.
 *
 * @param repoRoot the checkout the diff came from, whose repository the row must name
 * @param diffSha256 the full sha256 of the diff about to be reviewed
 * @param home the state home holding the extension register and the supervisor pin
 * @returns the approving row, or none, and the note when anything was unread
 */
export function readApproval({
  branch,
  diffSha256,
  home,
  lane,
  repoRoot,
}: {
  branch: string;
  diffSha256: string;
  home: string;
  lane: ReviewLane;
  repoRoot: string;
}): DiffApproval {
  const register = readPassExtensions({ home });
  if (register.isErr()) {
    return { note: `${register.error.message}, so no extension was read`, row: undefined };
  }
  const { unreadable } = register.value;
  const unreadNote =
    unreadable.length === 0
      ? undefined
      : `${String(unreadable.length)} pass-extension row(s) would not decode and approve nothing (${unreadable.map((line) => line.detail).join("; ")})`;
  const named = register.value.rows.filter(
    (row) => row.branch === branch && row.lane === lane && row.diffSha256 === diffSha256,
  );
  if (named.length === 0) {
    return { note: unreadNote, row: undefined };
  }
  const granted = grantedByThePin({ home, rows: named });
  if (granted.rows.length === 0) {
    return { note: granted.note, row: undefined };
  }
  const candidates = granted.rows;
  // Only a diff some row names pays for the git call that says which repository this checkout is.
  const gitCommonDir = resolveGitCommonDir({ cwd: repoRoot });
  if (gitCommonDir.isErr()) {
    return { note: `which repository ${repoRoot} is could not be read, so no extension was read`, row: undefined };
  }
  return {
    note: unreadNote,
    row: approvalFor({ branch, diffSha256, gitCommonDir: gitCommonDir.value, lane, rows: candidates }),
  };
}

/**
 * The rows the session holding the supervisor pin — in THIS home, the one the gate reads — granted. A row is only as
 * good as its grantor: one minted under a caller-chosen `--home` whose pin named the caller, and carried into this
 * register some other way, names a grantor this pin does not, and approves nothing. A pin that is absent or will
 * not read approves no row at all.
 *
 * @param rows the rows naming this diff on this branch and lane
 * @returns the rows the pinned supervisor granted, and a note when any were set aside
 */
function grantedByThePin({ home, rows }: { home: string; rows: readonly CodexPassExtension[] }): {
  readonly rows: readonly CodexPassExtension[];
  readonly note: string | undefined;
} {
  const pin = readSupervisorPinDisposition({ home });
  if (pin.kind === "absent") {
    return { note: "no supervisor pin is recorded, so no extension's grantor can be shown to hold it", rows: [] };
  }
  if (pin.kind === "unreadable") {
    return { note: `${pin.why}, so no extension's grantor can be shown to hold it`, rows: [] };
  }
  const kept = rows.filter((row) => isRegisteredSupervisor({ record: pin.record, session: row.grantedBy }));
  if (kept.length === rows.length) {
    return { note: undefined, rows: kept };
  }
  return {
    note:
      `${String(rows.length - kept.length)} extension row(s) naming this diff were granted by a session that does ` +
      `not hold the supervisor pin (${supervisorPinLabel({ pin: pin.record })}) and approve nothing`,
    rows: kept,
  };
}
