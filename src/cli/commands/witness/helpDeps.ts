/**
 * The real effects behind `witness help`'s seams — the facts read fresh off the home, Slack's own read of the
 * thread, and the capture chain the verb shares with the listener. The journal and lock are `./deps.ts`'s, the
 * same every other witness verb takes; this is only the wiring, the logic is `../../../live/witness/help.ts`'s.
 */
import { logger } from "#lib/logger.js";
import { err, ok, type Result } from "#lib/result.js";
import { doorLedgerPort } from "../../../admit/doorLedgerPort.js";
import { makeSlackApi } from "../../../corpus/slack/api.js";
import type { SlackWriteTransport } from "../../../corpus/slack/writeTransport.js";
import { currentlyIgnoredConversations } from "../../../live/ask/ignoredConversationStore.js";
import { currentlyIgnoredAsks } from "../../../live/ask/ignoreStore.js";
import { parseAskLifecycleLog } from "../../../live/ask/lifecycle.js";
import { slackAskLedgers } from "../../../live/ask/ports.js";
import { capturedMentionHandler } from "../../../live/listen/capture.js";
import { type EmittedMention, emittedMention } from "../../../live/listen/handoff.js";
import type { ListenLog } from "../../../live/listen/socket.js";
import { admitResponder } from "../../../live/listen/whitelist.js";
import { loadResponderWhitelist } from "../../../live/listen/whitelistStore.js";
import { emptyWitnessState } from "../../../live/listen/witnessState.js";
import { witnessStatePort } from "../../../live/listen/witnessStateStore.js";
import { fetchCompleteSlackThread } from "../../../live/slack/pagination.js";
import type { WitnessHelpDeps, WitnessHelpFacts, WitnessHelpRequest } from "../../../live/witness/help.js";
import { type WitnessHelpError, WitnessHelpErrors } from "../../../live/witness/helpErrors.js";
import { helpFactsFrom } from "../../../live/witness/helpFacts.js";
import { helpThreadVerdict } from "../../../live/witness/helpThread.js";
import { witnessJournalPort } from "../../../live/witness/journalStore.js";
import type { SupervisorSession } from "../../../supervisor/session.js";
import { liveCaptureDeps } from "../listen/liveCapture.js";
import { productionWitnessJournalDeps } from "./deps.js";

/**
 * Every effect `witness help` needs, for real: the journal and lock, the facts read fresh off the home under
 * that lock, and the listener's own capture chain (👀, the card, the lifecycle rows) over the bot transport.
 *
 * @param home the resolved state home
 * @param openOverride whether the journalled `responder-allow-open` grant is open, exactly as the listener asks it
 * @param supervisor the visible supervisor session the card is attributed to, when there is one
 * @param token the bot token the thread re-read uses — a read, beside the transport's writes
 * @param transport the bot's Slack write transport — the door every capture effect posts through
 * @returns the real help seams
 */
export function productionWitnessHelpDeps({
  home,
  openOverride,
  supervisor,
  token,
  transport,
}: {
  home: string;
  openOverride: boolean;
  supervisor: SupervisorSession | undefined;
  token: string;
  transport: SlackWriteTransport;
}): WitnessHelpDeps {
  const journal = productionWitnessJournalDeps({ home, journal: witnessJournalPort() });
  const log: ListenLog = ({ line }) => {
    logger.error({ msg: `witness help: ${line}` });
  };
  return {
    append: journal.append,
    capture: async ({ mention }) => {
      const askLedgers = slackAskLedgers();
      const { checklist, reaction } = liveCaptureDeps({
        asks: askLedgers.asks,
        doorLedger: doorLedgerPort(),
        home,
        log,
        supervisor,
        transport,
      });
      let emitted: EmittedMention | undefined;
      const handler = capturedMentionHandler({
        checklist,
        lifecycle: { askLedgers, home, log },
        reaction,
        sink: async (captured) => {
          emitted = emittedMention({ mention: captured });
          await Promise.resolve();
        },
      });
      await handler(mention);
      return emitted;
    },
    facts: ({ nowIso, request }) => helpFactsOfHome({ home, nowIso, openOverride, request }),
    lock: journal.lock,
    nowIso: journal.nowIso,
    readJournal: journal.readJournal,
    thread: ({ request }) => helpThreadOfSlack({ home, openOverride, request, token, transport }),
  };
}
/** The facts a help is judged on, read fresh off the home — the snapshot, both ignore registries, the lifecycle. */
async function helpFactsOfHome({
  home,
  nowIso,
  openOverride,
  request,
}: {
  home: string;
  nowIso: string;
  openOverride: boolean;
  request: WitnessHelpRequest;
}): Promise<Result<WitnessHelpFacts, WitnessHelpError>> {
  const witnessState = await witnessStatePort().read({ home });
  if (witnessState.isErr()) {
    return err(WitnessHelpErrors.state({ why: witnessState.error.message }));
  }
  const askLedgers = slackAskLedgers();
  const ignoredAsks = await currentlyIgnoredAsks({ home, ignoredAsks: askLedgers.ignoredAsks });
  const ignoredConversations = await currentlyIgnoredConversations({
    home,
    ignoredConversations: askLedgers.ignoredConversations,
  });
  const asksText = await askLedgers.asks.readAll({ home });
  // A ledger that cannot be read cannot say an ask is not ignored or already captured, so the help is refused naming it.
  if (ignoredAsks.isErr()) {
    return err(WitnessHelpErrors.state({ why: ignoredAsks.error.message }));
  }
  if (ignoredConversations.isErr()) {
    return err(WitnessHelpErrors.state({ why: ignoredConversations.error.message }));
  }
  if (asksText.isErr()) {
    return err(WitnessHelpErrors.state({ why: asksText.error.message }));
  }
  let snapshot = emptyWitnessState();
  if (witnessState.value.state !== undefined) {
    snapshot = witnessState.value.state;
  }
  return ok(
    helpFactsFrom({
      ignoredAsks: ignoredAsks.value,
      ignoredConversations: ignoredConversations.value,
      lifecycleEvents: parseAskLifecycleLog({ text: asksText.value }).events,
      nowIso,
      openOverride,
      request,
      whitelist: loadResponderWhitelist({ home }),
      witnessState: snapshot,
    }),
  );
}

/** Slack's own read of the help's thread, checked by `helpThreadVerdict` against the same whitelist a tag crosses. */
async function helpThreadOfSlack({
  home,
  openOverride,
  request,
  token,
  transport,
}: {
  home: string;
  openOverride: boolean;
  request: WitnessHelpRequest;
  token: string;
  transport: SlackWriteTransport;
}): ReturnType<WitnessHelpDeps["thread"]> {
  try {
    const self = await transport.whoAmI();
    if (self.userId === undefined) {
      return err(WitnessHelpErrors.threadUnreadable({ why: "auth.test named no bot user id" }));
    }
    const { channel, threadTs } = request.key;
    const thread = await fetchCompleteSlackThread({ api: makeSlackApi({ token }), channel, threadTs });
    if (thread.isErr()) {
      return err(WitnessHelpErrors.threadUnreadable({ why: thread.error.message }));
    }
    const whitelist = loadResponderWhitelist({ home });
    return helpThreadVerdict({
      admits: ({ userId }) => admitResponder({ openOverride, userId, whitelist }).admitted,
      request,
      rows: thread.value.rawMessages,
      selfUserId: self.userId,
    });
  } catch (cause) {
    return err(WitnessHelpErrors.threadUnreadable({ why: cause instanceof Error ? cause.message : String(cause) }));
  }
}
