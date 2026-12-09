/**
 * The sweep's staleness probe for a live card — its third source, after the worker's transcript and the screen
 * (`./sweepCard.ts`'s header): when the card last changed, the worst stall of the turn, and whether the reason is
 * that nobody started the card's `turn watch` clock.
 */
import type { Result } from "#lib/result.js";

import { bundledLauncherPath } from "../../../lib/pluginRoot.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import type { AskLifecycle } from "../../../live/ask/lifecycle.js";
import type { ProcessSnapshot } from "../../../live/standing/inspect.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import {
  openProgressGap,
  type ProgressGap,
  type ProgressLog,
  progressGapsExceeding,
  readProgressLog,
  worstProgressGap,
} from "../../../live/turn/progressLog.js";
import type { TurnStoreError } from "../../../live/turn/turnRecordErrors.js";

/**
 * Whether any live process is the `turn watch` ticker for this dispatch's own brief. Pure.
 *
 * Matched on the BRIEF PATH, not just the verb: a machine running the loop answers several asks at once and
 * `--brief` is the only argument that names which ask a ticker belongs to. An `unreadable` table is
 * `undefined` rather than `false` for the reason `../../../live/standing/inspect.ts` keeps that arm at all —
 * "no ticker is running" is a verdict, and a table nobody could read establishes neither.
 *
 * @param briefPath the brief this dispatch's ticker would have been started with
 * @param snapshot one reading of the process table
 * @returns whether a ticker is running, or `undefined` when the table could not be read
 */
export function tickerRunning({
  briefPath,
  snapshot,
}: {
  briefPath: string;
  snapshot: ProcessSnapshot;
}): boolean | undefined {
  if (snapshot.kind === "unreadable") {
    return undefined;
  }
  return snapshot.rows.some((row) => row.argv.includes("turn watch") && row.argv.includes(briefPath));
}

/**
 * The clause a `card-stale:` line carries when the reason the card stopped moving is that nobody started its
 * clock — the cause beside the symptom, and the exact command that fixes it. Pure.
 *
 * **Why this rides the existing line instead of being its own.** MEASURED on ask
 * a real ask: the loop session read `card-stale:`, then ran
 * `pgrep -fl "turn watch"` twice five minutes apart to work out WHY, then composed the remedy by hand. Every
 * step after the first is something the sweep already had the information to say. A second line would make
 * the reader join two, which is the same cost in a different place — and rule 7 is about what a reader has
 * to hold, not about how many lines a program prints.
 *
 * `undefined` in either direction prints nothing: a ticker that IS running means the card is stale for some
 * other reason and this has no business guessing at it, and a table nobody could read is not evidence.
 *
 * **The launcher is passed in RESOLVED, and that is the whole of the launcher-path fix.** The clause never
 * emits the literal `"${CLAUDE_PLUGIN_ROOT}/bin/slopweaver"` — the form a `SKILL.md` correctly
 * uses, because the harness substitutes it there. The loop session that reads this line sends it to a
 * WORKER, who pastes it into a shell, where that variable is empty: the command would become
 * `/bin/slopweaver`, which does not exist, and the trailing `&` means the shell backgrounds the failure
 * and reports exit 0. The remedy would be inert in exactly the case it exists for. See
 * `../../../lib/pluginRoot.ts`'s `bundledLauncherPath`, and the `unexpanded-plugin-root` gate that now
 * refuses the literal.
 *
 * @param briefPath the brief the remedy command must name
 * @param launcher the absolute `bin/slopweaver` path the worker is to run, resolved by the caller so this
 *   stays pure
 * @param running whether a ticker is running, from {@link tickerRunning}
 * @returns the clause to append, or the empty string when there is nothing to say
 */
export function tickerMissingClause({
  briefPath,
  launcher,
  running,
}: {
  briefPath: string;
  launcher: string;
  running: boolean | undefined;
}): string {
  if (running !== false) {
    return "";
  }
  return (
    "; no `turn watch` process is running for this dispatch, which is why — send the worker: " +
    `\`"${launcher}" turn watch --brief ${briefPath} &\``
  );
}

/**
 * How long a live card may go unchanged before the sweep says so out loud.
 *
 * Five minutes, and it is measured rather than picked: run over three real dogfood turns, a
 * five-minute bound fires on ALL THREE and a ten-minute bound on only two, so five is the smallest bound
 * that catches every turn the owner actually complained about. See
 * `src/__tests__/unit/live/turn/progressLog.test.ts`, which asserts the exact gaps off that day's timeline.
 *
 * @internal
 */
export const CARD_STALE_AFTER_MINUTES = 5;

/**
 * The sweep's own line for a card that has stopped moving while its worker is alive — the staleness probe,
 * reported where a supervisor already looks rather than on a board nobody opens. Pure; the effectful shell
 * is {@link staleCardLine}.
 *
 * This is only possible because every writer records its writes: `turn answer` DELETES the card, and Slack
 * exposes no edit history, so the progress log is the only place a gap can be measured at all.
 *
 * ## It used to describe the past in the present tense, and it under-reported
 *
 * MEASURED on two live tags. The line was built from
 * `progressGapsExceeding(...)[length - 1]` — the most RECENT qualifying gap, taken into a binding named
 * `worst` — and that array is a turn's whole history, so a gap never leaves it once it qualifies. Two
 * defects fell out of the one expression:
 *
 * - **One card was announced as "not changed for 5.1m" while it was writing every twenty seconds.** 64
 *   writes, the last 0.4m before the sweep ran; the 5.1m gap it named had closed 48 minutes earlier. The
 *   day's other card, with identical freshness and no historical gap, drew no alarm. One brief stall early in a
 *   turn made the alarm fire for the rest of that turn's working life.
 * - **That other card's real 9.2m stall was reported as 5.1m**, because a smaller qualifying gap came later
 *   and "last" is not "worst".
 *
 * So the present-tense claim now comes from {@link openProgressGap} — the one gap that is still open — and
 * the number a reader should act on comes from {@link worstProgressGap}. When the turn's worst stall is
 * worse than the one in progress, the line says so in the PAST tense rather than conflating the two.
 *
 * @param entry the ask being swept
 * @param log the turn's folded progress log
 * @param nowIso the current instant, which closes the open gap
 * @param startedIso when the card was first posted — the first boundary
 * @returns the line to write, or `undefined` while the card is keeping up
 */
export function cardStaleSweepLine({
  entry,
  log,
  nowIso,
  startedIso,
  tickerClause = "",
}: {
  entry: AskIdentity;
  log: ProgressLog;
  nowIso: string;
  startedIso: string;
  tickerClause?: string;
}): string | undefined {
  const bounds = { boundMinutes: CARD_STALE_AFTER_MINUTES, log, nowIso, startedIso };
  const open = openProgressGap(bounds);
  if (open === undefined) {
    return undefined;
  }
  const worst = worstProgressGap({ gaps: progressGapsExceeding(bounds) });
  return (
    `card-stale: ${entry.channel}/${entry.messageTs} — the card has not changed for ` +
    `${String(open.minutes)}m (since ${open.fromIso}) while its worker is still working` +
    worstStallPart({ open, worst }) +
    tickerClause
  );
}

/**
 * The past-tense half of {@link cardStaleSweepLine}: empty unless an EARLIER stall beat the one in progress.
 *
 * @param open the gap currently open, already reported in the present tense
 * @param worst the longest gap of the whole turn
 * @returns the clause to append, or the empty string when the open gap is already the worst
 */
function worstStallPart({ open, worst }: { open: ProgressGap; worst: ProgressGap | undefined }): string {
  if (worst === undefined || worst.minutes <= open.minutes) {
    return "";
  }
  return `; its worst stall this turn was ${String(worst.minutes)}m (since ${worst.fromIso}), already closed`;
}

/**
 * {@link cardStaleSweepLine} for one ask, reading its progress log from the store.
 *
 * @param briefPath this dispatch's own brief, which names which ticker would be its own
 * @param entry the ask being swept
 * @param home the resolved state home
 * @param nowIso the current instant
 * @param snapshot one reading of the process table, for the ticker clause
 * @param stores the turn stores the progress log is read from
 * @returns the line to write, `undefined` while the card is keeping up, or the store's refusal
 */
export async function staleCardLine({
  briefPath,
  entry,
  home,
  nowIso,
  snapshot,
  stores,
}: {
  briefPath: string;
  entry: AskLifecycle;
  home: string;
  nowIso: string;
  snapshot: ProcessSnapshot;
  stores: TurnStores;
}): Promise<Result<string | undefined, TurnStoreError>> {
  const log = await readProgressLog({ askIdentity: entry, home, turnRecords: stores.turnRecords });
  return log.map((value) =>
    cardStaleSweepLine({
      entry,
      log: value,
      nowIso,
      startedIso: entry.capturedIso,
      tickerClause: tickerMissingClause({
        briefPath,
        launcher: bundledLauncherPath({ importMetaUrl: import.meta.url }),
        running: tickerRunning({ briefPath, snapshot }),
      }),
    }),
  );
}
