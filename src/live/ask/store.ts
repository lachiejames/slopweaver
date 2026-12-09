/**
 * The ask-lifecycle log's effectful edge: append one event, read the log back — through the `slack-asks` ledger
 * (`./ports.ts`), never a file.
 *
 * Thin on purpose — every decision lives in `./lifecycle.ts`, which is pure and testable by calling it directly. What
 * is here is the port's calls and the refusals they can carry: every function takes the ask lifecycle port as a
 * REQUIRED field, and an outage of the store is the caller's refusal (`ASK_LEDGER_STORE_UNAVAILABLE`), never an empty
 * log. The ledger is durable per append, which is the property the old fsync per line bought: the whole point of this
 * log is surviving a crash between "Slack accepted the answer" and "the local event was appended".
 */
import { err, ok, type Result } from "#lib/result.js";

import type { AskLedgerError } from "./errors.js";
import type { AskIdentity } from "./identity.js";
import {
  type AppendableAskLifecycleEvent,
  type AskLifecycle,
  askLifecycleKey,
  foldAskLifecycle,
  parseAskLifecycleLog,
} from "./lifecycle.js";
import type { AskLifecyclePort } from "./ports.js";

/**
 * Append one event to the ask-lifecycle ledger.
 *
 * @param asks the ask lifecycle port
 * @param event the event to append
 * @param home the state home
 * @returns nothing once the event is stored, or the ledger's refusal
 */
export async function appendAskLifecycleEvent({
  asks,
  event,
  home,
}: {
  asks: AskLifecyclePort;
  event: AppendableAskLifecycleEvent;
  home: string;
}): Promise<Result<void, AskLedgerError>> {
  return asks.append({ event, home });
}

/**
 * Read the ask-lifecycle ledger as the text the retired log held. A home that has never captured an ask is the empty
 * string; an unreachable store is the refusal, never `""`.
 *
 * @param asks the ask lifecycle port
 * @param home the state home
 * @returns the log's text, or the ledger's refusal
 */
export async function readAskLifecycleText({
  asks,
  home,
}: {
  asks: AskLifecyclePort;
  home: string;
}): Promise<Result<string, AskLedgerError>> {
  return asks.readAll({ home });
}

/**
 * Ensure this exact ask has a `captured` event on the ledger, WITHOUT ever appending a second one for an ask some
 * earlier entrance already captured — the live listener's own `withCapturedLifecycle`, or a prior
 * `turn brief`/`turn dispatch` call for the same ask. The ledger's unique key closes the race two entrances racing
 * to be first used to have: the second append is refused by the insert, not by a read that both of them passed.
 *
 * Every entrance that could legitimately be the FIRST thing to see a given ask calls this before appending anything
 * else for it. Without an entry to open, `foldAskLifecycle` silently IGNORES every later event for that key (see its
 * own header for why that is the fold's whole value, not a gap).
 *
 * `text` is passed EXPLICITLY rather than read off a wider object the caller happens to hold, so the field is a
 * contract instead of a spread's side effect.
 *
 * @param asks the ask lifecycle port
 * @param askIdentity the exact ask
 * @param surface which surface addressed the bot
 * @param text what was asked, when the caller has it — a hand-built brief entrance may not
 * @param userId who asked
 * @param home the state home
 * @returns whether this call created the event, or the ledger's refusal
 */
export async function ensureCapturedAskLifecycle({
  asks,
  askIdentity,
  surface,
  text,
  userId,
  home,
}: {
  asks: AskLifecyclePort;
  askIdentity: AskIdentity;
  surface: "channel" | "dm";
  text?: string | undefined;
  userId: string;
  home: string;
}): Promise<Result<{ readonly created: boolean }, AskLedgerError>> {
  return asks.ensureCaptured({
    event: {
      channel: askIdentity.channel,
      kind: "captured",
      messageTs: askIdentity.messageTs,
      surface,
      threadTs: askIdentity.threadTs,
      tsIso: new Date().toISOString(),
      userId,
      ...(text === undefined ? {} : { text }),
    },
    home,
  });
}

/**
 * Recover the capture-time checklist's `{turnId, workingTs}` for one ask, when the driving session never passed
 * `--turn-id`/`--working-ts` to `turn brief` itself. Reads and folds the whole ledger — a best-effort recovery path
 * called at most once per brief, never a hot loop.
 *
 * @param asks the ask lifecycle port
 * @param askIdentity the exact ask to look up
 * @param home the state home
 * @returns the started ref, `undefined` when no `checklist-posted` event was ever folded in for this ask, or the refusal
 */
export async function startedRefForAsk({
  asks,
  askIdentity,
  home,
}: {
  asks: AskLifecyclePort;
  askIdentity: AskIdentity;
  home: string;
}): Promise<Result<{ readonly turnId: string; readonly workingTs: string } | undefined, AskLedgerError>> {
  const text = await asks.readAll({ home });
  if (text.isErr()) {
    return err(text.error);
  }
  const folded = foldAskLifecycle({ events: parseAskLifecycleLog({ text: text.value }).events });
  return ok(folded.get(askLifecycleKey({ askIdentity }))?.started);
}

/**
 * One ask, as the lifecycle fold currently has it — the store read behind every verb that acts on an ask some EARLIER
 * turn captured.
 *
 * Lives here rather than beside its first caller because it is owned by neither of them: `turn ignore` needs it to
 * know whether an indicator was ever raised, and `turn settle-reaction` needs it to refuse a message the bot never
 * touched. A verb that skipped this read and settled on `--channel`/`--message-ts` alone could stamp a lifecycle
 * reaction onto any message in the workspace, which is a signal invented rather than corrected.
 *
 * @param asks the ask lifecycle port
 * @param channel the ask's channel
 * @param home the resolved state home
 * @param messageTs the addressing message's own ts
 * @returns the folded entry, `undefined` when the listener never captured this ask, or the refusal
 */
export async function capturedAskFor({
  asks,
  channel,
  home,
  messageTs,
}: {
  asks: AskLifecyclePort;
  channel: string;
  home: string;
  messageTs: string;
}): Promise<Result<AskLifecycle | undefined, AskLedgerError>> {
  const text = await asks.readAll({ home });
  if (text.isErr()) {
    return err(text.error);
  }
  const { events } = parseAskLifecycleLog({ text: text.value });
  return ok(foldAskLifecycle({ events }).get(JSON.stringify([channel, messageTs])));
}
