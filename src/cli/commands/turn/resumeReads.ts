/**
 * The three reads every `turn resume` mode opens on — whether the ask is ignored now, its current-generation
 * dispatch record, and the first answer it already posted — shared by `./resume.ts`'s LOAD and FAILED modes and
 * `./resumeFinish.ts`'s FINISH mode, each answering a refusal as a plain message the mode words for itself.
 */
import { err, ok, type Result } from "../../../lib/result.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import { currentlyIgnoredConversations } from "../../../live/ask/ignoredConversationStore.js";
import { ignoredEntranceVerdict } from "../../../live/ask/ignoredEntrance.js";
import { currentlyIgnoredAsks } from "../../../live/ask/ignoreStore.js";
import type { FirstAnsweredEvent } from "../../../live/ask/lifecycleEvents.js";
import { capturedAskFor } from "../../../live/ask/store.js";
import type { FreshDispatchRecord } from "../../../live/turn/dispatch.js";
import { currentGenerationDispatchRecord, noDispatchRecordReason } from "../../../live/turn/dispatchStore.js";
import type { TurnStores } from "../../../live/turn/ports.js";

/** What every mode is handed: the dispatch token, the home and the stores. */
export interface ResumeContext {
  readonly dispatchId: string;
  readonly home: string;
  readonly stores: TurnStores;
}

/**
 * Whether this ask, or its conversation, is permanently ignored now — read off both ignore ledgers.
 *
 * @param askIdentity the ask the dispatch token names
 * @param home the state home
 * @param stores the turn stores, whose ask ledgers hold the ignores
 * @returns which ignore applies, `undefined` when none does, or the ledger's refusal message
 */
export async function ignoredNow({
  askIdentity,
  home,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  stores: TurnStores;
}): Promise<Result<ReturnType<typeof ignoredEntranceVerdict>, string>> {
  const ignoredAsks = await currentlyIgnoredAsks({ home, ignoredAsks: stores.askLedgers.ignoredAsks });
  if (ignoredAsks.isErr()) {
    return err(ignoredAsks.error.message);
  }
  const ignoredConversations = await currentlyIgnoredConversations({
    home,
    ignoredConversations: stores.askLedgers.ignoredConversations,
  });
  if (ignoredConversations.isErr()) {
    return err(ignoredConversations.error.message);
  }
  return ok(
    ignoredEntranceVerdict({
      askIdentity,
      ignoredAsks: ignoredAsks.value,
      ignoredConversations: ignoredConversations.value,
    }),
  );
}

/**
 * The ask's current-generation dispatch record, or the reason there is none — the one read every mode opens on.
 *
 * @param askIdentity the ask the dispatch token names
 * @param context the dispatch token, home and stores
 * @returns the record, or the line to refuse with (an outage's own message, or the absent-record reason)
 */
export async function currentRecordOrReason({
  askIdentity,
  context,
}: {
  askIdentity: AskIdentity;
  context: ResumeContext;
}): Promise<Result<FreshDispatchRecord, string>> {
  const { home, stores } = context;
  const record = await currentGenerationDispatchRecord({ askIdentity, home, stores });
  if (record.isErr()) {
    return err(record.error.message);
  }
  if (record.value !== undefined) {
    return ok(record.value);
  }
  const reason = await noDispatchRecordReason({ askIdentity, home, turnRecords: stores.turnRecords });
  return err(reason.isErr() ? reason.error.message : reason.value);
}

/**
 * The first answer this ask's dispatch already posted, when one stands.
 *
 * @param askIdentity the ask the dispatch token names
 * @param context the home and stores
 * @returns the event, `undefined`, or the ledger's refusal message
 */
export async function firstAnswerOf({
  askIdentity,
  context,
}: {
  askIdentity: AskIdentity;
  context: ResumeContext;
}): Promise<Result<FirstAnsweredEvent | undefined, string>> {
  const captured = await capturedAskFor({
    asks: context.stores.askLedgers.asks,
    channel: askIdentity.channel,
    home: context.home,
    messageTs: askIdentity.messageTs,
  });
  return captured.map((ask) => ask?.firstAnswer).mapErr((error) => error.message);
}
