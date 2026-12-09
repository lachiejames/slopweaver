/**
 * What `turn brief` reads about the ask's OTHER state before it writes the brief: the same asker's other
 * in-flight asks, whether `witness help` opened this ask rather than a tag, and whether its thread stood the
 * bot down. Each is a read of a durable
 * log under the home, kept here so the verb's own module stays under the file-size ratchet.
 */
import { logger } from "#lib/logger.js";
import type { Result } from "#lib/result.js";
import { readAskContext } from "../../../live/ask/askContext.js";
import { type ActiveAsk, activeAsks } from "../../../live/ask/burst.js";
import type { AskLedgerError } from "../../../live/ask/errors.js";
import type { SlackAskLedgers } from "../../../live/ask/ports.js";
import { unpromptedHelpFor } from "../../../live/witness/help.js";
import type { WitnessJournalPort } from "../../../live/witness/journalStore.js";
import { threadStandDown } from "../../../live/witness/standDown.js";
import type { BriefTarget } from "./briefTarget.js";

/**
 * The SAME asker's other in-flight asks, read fresh off the ask ledger — what the brief carries so a follow-up can
 * be JUDGED rather than parked behind the ask it follows. It excludes this ask's own entry, and both ignore
 * registries plus the sweep's own staleness bound apply, so a dead holder is never named to the judge. A ledger that
 * cannot be read refuses: a brief that silently named no other asks would let a follow-up be judged blind.
 *
 * @param askLedgers the lifecycle and both ignore registries the active asks are folded from
 * @param home the resolved state home
 * @param target the brief's target
 * @returns the asker's other live asks, oldest first as the lifecycle folds them, or the first ledger's refusal
 */
export async function otherActiveAsksFor({
  askLedgers,
  home,
  target,
}: {
  askLedgers: SlackAskLedgers;
  home: string;
  target: BriefTarget;
}): Promise<Result<readonly ActiveAsk[], AskLedgerError>> {
  const context = await readAskContext({ askLedgers, home });
  return context.map(({ events, ignoredAsks, ignoredConversations }) =>
    activeAsks({ events, ignored: ignoredAsks, ignoredConversations, nowIso: new Date().toISOString() }).filter(
      (ask) => ask.userId === target.userId && ask.messageTs !== target.messageTs,
    ),
  );
}

/**
 * What the witness journal says about this ask, from ONE read: whether `witness help` opened it (a `helped` row
 * naming its message) and whether somebody in its thread stood the bot down (a `stood-down` row anywhere in the
 * thread).
 *
 * An unreadable journal is said on stderr and reads as a plain tag in a thread that never stood down. That is
 * deliberate for both halves, and the second was weighed: refusing the
 * brief instead was considered, but one corrupt line would then stop EVERY tag in the workspace being answered, while the
 * harm it prevents is answering a steer in a thread whose author tagged the bot to say it.
 *
 * @param home the resolved state home
 * @param target the brief's target
 * @param witnessJournal the witness journal port
 * @returns the two flags the brief carries
 */
export async function witnessAskContextFor({
  home,
  target,
  witnessJournal,
}: {
  home: string;
  target: BriefTarget;
  witnessJournal: WitnessJournalPort;
}): Promise<{
  readonly unprompted: boolean;
  readonly stoodDown: boolean;
}> {
  const events = await witnessJournal.read({ home });
  if (events.isErr()) {
    logger.error({
      msg: `turn brief: could not read the witness journal, so this brief reads as a tag in a thread that never stood the bot down — ${events.error.message}`,
    });
    return { stoodDown: false, unprompted: false };
  }
  const { channel, messageTs, threadTs } = target;
  return {
    stoodDown: threadStandDown({ channel, events: events.value, threadTs }) !== undefined,
    unprompted: unpromptedHelpFor({ channel, events: events.value, messageTs }),
  };
}
