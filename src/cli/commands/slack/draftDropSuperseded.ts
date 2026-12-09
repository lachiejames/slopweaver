/**
 * The drops a re-cut owes the held rows it supersedes, and the read-back that proves none shed the owner's yes
 * (`./draftJudgementRun.ts`'s `slack draft drop` and `./draftPark.ts`'s `--supersedes`).
 */
import { logger } from "../../../lib/logger.js";
import { dropShedsApproval } from "../../../outbound/slack/draftApproval.js";
import { foldSlackDraftLog, parseSlackDraftLog } from "../../../outbound/slack/draftLog.js";
import type { JudgementDeps } from "./draftJudgementAppend.js";

/**
 * Drop each row a new cut supersedes, once that cut is parked, then read the register back. The caller holds the
 * register lock and derived the cut's approval under it (`./draftApprovalResolve.ts`'s `approvalUnderLock`), so an
 * approve landing while `record` read Slack is inherited rather than left behind.
 *
 * @param deps the injected world, for the register and the clock
 * @param home the state home the register lives under
 * @param id the cut just parked, which the drop notes name
 * @param supersedes the held rows it re-cuts
 * @returns true when every drop landed and none shed the owner's yes
 */
export function dropSuperseded({
  deps,
  home,
  id: recut,
  supersedes,
}: {
  deps: JudgementDeps;
  home: string;
  id: string;
  supersedes: readonly string[];
}): boolean {
  // "superseded by <id>" is the wording `draftLiveCut.ts` follows to the cut that stands.
  const note = `superseded by ${recut} (recorded with --supersedes)`;
  for (const [index, id] of supersedes.entries()) {
    const dropped = deps.appendEvent({ event: { id, kind: "dropped", note, tsIso: deps.nowIso() }, home });
    if (dropped.isErr()) {
      const held = supersedes.slice(index);
      logger.error({
        msg:
          `${dropped.error.message} — ${recut} WAS parked, and ${held.join(", ")} ${held.length === 1 ? "is" : "are"} ` +
          `still held. Spend ${held.length === 1 ? "it" : "each"}: ` +
          held.map((heldId) => `slopweaver slack draft drop ${heldId} --note "${note}"`).join(" ; "),
      });
      return false;
    }
  }
  return dropsKeptOwnerYes({ deps, home, ids: supersedes, note });
}

/**
 * Re-read the register after drops are journalled and say, for each dropped row, whether the owner's yes it carried now
 * sits on a held cut carrying neither it nor a declared change of meaning. Every judging verb decides and drops under
 * the register lock, so no approve or re-cut lands between them; this read-back is the backstop for a
 * writer that does not take the lock, and since a drop cannot be taken back, the error names what the cut owes.
 *
 * @param deps the register's read
 * @param home the state home the register lives under
 * @param ids the rows just dropped
 * @param note the drop's note, which decides whether the drop was a re-cut's
 * @returns true when no dropped row shed the owner's yes
 */
export function dropsKeptOwnerYes({
  deps,
  home,
  ids,
  note,
}: {
  deps: Pick<JudgementDeps, "readLog">;
  home: string;
  ids: readonly string[];
  note: string;
}): boolean {
  const after = foldSlackDraftLog({ log: parseSlackDraftLog({ lines: deps.readLog({ home }) }) });
  const shed = ids
    .map((id) => after.find((item) => item.id === id))
    .filter((row) => row !== undefined)
    .map((row) => dropShedsApproval({ items: after, note, row }))
    .filter((problem) => problem !== undefined);
  for (const problem of shed) {
    logger.error({
      msg: `${problem.dropped} WAS dropped, and a write racing this verb left what it owed the owner behind: ${problem.message}.`,
    });
  }
  return shed.length === 0;
}
