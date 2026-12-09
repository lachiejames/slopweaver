/**
 * The refusals `slopweaver turn answer`'s direct mode owes an ask before it posts anything — facts about the
 * ask that no file the caller hands in can override.
 *
 * Split out of `./loadInputs.ts`, which reads and validates the inputs; this is what it asks the ask-lifecycle
 * log about them: is the ask still waiting on the owner, and is the `--decision` file the one the log
 * dispatched. `./postAnswer.ts` asks the ignore registries the third: is the ask, or its conversation,
 * permanently ignored.
 */
import { isDeepStrictEqual } from "node:util";
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import type { AskLedgerError } from "../../../live/ask/errors.js";
import { type AskIdentity, askIdentityOf } from "../../../live/ask/identity.js";
import { currentlyIgnoredConversations } from "../../../live/ask/ignoredConversationStore.js";
import { ignoredEntranceVerdict } from "../../../live/ask/ignoredEntrance.js";
import { currentlyIgnoredAsks } from "../../../live/ask/ignoreStore.js";
import {
  askLifecycleKey,
  parseAskLifecycleLog,
  type RecordedRespondDecision,
  terminalAskLifecycleEvent,
} from "../../../live/ask/lifecycle.js";
import type { AskLifecyclePort, SlackAskLedgers } from "../../../live/ask/ports.js";
import { capturedAskFor } from "../../../live/ask/store.js";
import { earlierCardsForAsk } from "../../../live/turn/earlierCards.js";
import { followThroughAdmissible } from "../../../live/turn/firstAnswer.js";
import type { PostedRef } from "../../../live/turn/run.js";
import type { RespondDecision } from "../../../live/turn/tier.js";
import { turnErrorLines } from "../../../live/turn/turnErrors.js";
import type { AnswerFormAnswer } from "../../../outbound/assistant/answerForm.js";
import { type TurnCommandError, TurnCommandErrors } from "./errors.js";

/**
 * What the ask ledger must say before any effect of a send: this ask's earlier cards, and whether a follow-through
 * answer is admissible over the answer already standing. Read BEFORE any effect — a ledger that cannot name this
 * ask's earlier cards refuses the send rather than leaving every one of them standing above the answer.
 *
 * @param answer the answer being sent, whose follow-through declaration is checked
 * @param asks the ask lifecycle port its capture and cards are read from
 * @param brief the brief naming the ask being answered
 * @param home the resolved state home
 * @returns the ask's earlier cards, or the lines to refuse the send with
 */
export async function ledgerAdmittedCards({
  answer,
  asks,
  brief,
  home,
}: {
  answer: AnswerFormAnswer;
  asks: AskLifecyclePort;
  brief: AskIdentity;
  home: string;
}): Promise<Result<readonly PostedRef[]>> {
  const captured = await capturedAskFor({ asks, channel: brief.channel, home, messageTs: brief.messageTs });
  if (captured.isErr()) {
    return err([captured.error.message]);
  }
  const earlierCards = await earlierCardsForAsk({ askIdentity: askIdentityOf({ source: brief }), asks, home });
  if (earlierCards.isErr()) {
    return err([earlierCards.error.message]);
  }
  const admissible = followThroughAdmissible({
    declaresFollowThrough: answer.followThrough !== undefined,
    standing: captured.value?.firstAnswer,
  });
  if (admissible.isErr()) {
    return err(turnErrorLines({ error: admissible.error }));
  }
  return ok(earlierCards.value);
}

/**
 * What the ask-lifecycle log says about the decision a direct-mode `--decision` file should be checked
 * against — `never-dispatched` when the gates before this check should proceed unhindered (a hand-authored
 * fixture that skips `turn dispatch` entirely stays a valid entrance), `current` with the most recent
 * `dispatched` event's own decision, or `resolved-since` when a REAL terminal event (`answered`,
 * `triaged-no-response`, `withheld`) landed after that dispatch — meaning the ask is already done and no
 * decision file, however well it matches, should be allowed to post another answer for it.
 *
 * A named gap, not yet closed here: this binds the DECISION to its generation, never the BRIEF. If the same
 * Slack message is edited (same `messageTs`, new text), re-briefed, and re-dispatched to a decision that
 * happens to be VALUE-IDENTICAL to an earlier, lease-expired generation's decision, a caller could still pass
 * a STALE brief file (the old question) alongside that value-identical decision and have it validate — the
 * answer would then be grounded against the wrong question. Closing it needs the same generation-binding
 * apparatus extended to brief identity (e.g. a content hash recorded on the `dispatched` event), which is
 * real follow-up scope, not a residual accepted the way the lease-collision/forged-log cases above are.
 *
 * A DELIBERATE non-goal, stated so it is not re-litigated: this checks the decision's VALUE against the
 * current generation's, never which FILE PATH the caller happened to read it from. A caller supplying an
 * older file whose parsed content is value-identical to the current generation's decision produces IDENTICAL
 * behaviour to supplying the current file — the same tier, the same needs, the same grounding rules apply
 * either way. Binding to file provenance instead of decision correctness would protect against nothing an
 * answer actually does differently; it is the invariant that matters (is this decision still the real one)
 * that this function enforces, not a stricter one (is this the literal same file) that a value-identical
 * re-judgement would still trip for no behavioural reason.
 */
type DispatchGenerationCheck =
  | { readonly kind: "never-dispatched" }
  | { readonly kind: "current"; readonly decision: RecordedRespondDecision }
  | { readonly kind: "resolved-since" };

/**
 * Classify one ask's dispatch generation from the raw ask-lifecycle log.
 *
 * Scans the raw log directly rather than through `foldAskLifecycle` on purpose: the fold's `lastEvent`
 * advances past a `dispatched` event the moment ANY later event is appended, including `lease-expired` —
 * which is a re-judgement CANDIDATE, not proof the recorded decision stopped being the real one, so it must
 * NOT count as "resolved". A genuinely terminal event (`answered`/`triaged-no-response`/`withheld`) does.
 *
 * This reads the LIFECYCLE LOG's own decision, never the durable `FreshDispatchRecord` — deliberately. The
 * record exists only for the `fresh-visible-session` tier and is written, together with its own matching
 * lifecycle event, by `recordFreshDispatch`'s single call — the log's last `dispatched` event is therefore
 * always at least as fresh as the record, never staler, because nothing writes a record without appending
 * its own lifecycle event at the same time. A record describing a NEWER generation than the log's own last
 * entry would require a second, uncoordinated writer this codebase does not have, for the same reason
 * `currentGenerationDispatchRecord` names its own residual check-then-use window as theoretical rather
 * than real: one visible session drives one ask's dispatch history at a time.
 *
 * @param askIdentity the ask to look up
 * @param asks the ask lifecycle port
 * @param home the resolved state home
 * @returns the classification described above, or the ask ledger's refusal
 */
async function dispatchGenerationCheck({
  askIdentity,
  asks,
  home,
}: {
  askIdentity: AskIdentity;
  asks: AskLifecyclePort;
  home: string;
}): Promise<Result<DispatchGenerationCheck, AskLedgerError>> {
  const text = await asks.readAll({ home });
  if (text.isErr()) {
    return err(text.error);
  }
  return ok(generationOf({ askIdentity, text: text.value }));
}

/**
 * {@link dispatchGenerationCheck}'s pure half: classify one ask's generation from the ledger's text.
 *
 * @param askIdentity the ask to look up
 * @param text the ask ledger as text
 * @returns the classification
 */
function generationOf({ askIdentity, text }: { askIdentity: AskIdentity; text: string }): DispatchGenerationCheck {
  const { events } = parseAskLifecycleLog({ text });
  const key = askLifecycleKey({ askIdentity });
  let decision: RecordedRespondDecision | undefined;
  let resolvedSince = false;
  for (const event of events) {
    if (askLifecycleKey({ askIdentity: event }) !== key) {
      continue;
    }
    if (event.kind === "dispatched") {
      decision = event.decision;
      resolvedSince = false;
    } else if (terminalAskLifecycleEvent({ event }) !== undefined) {
      resolvedSince = true;
    }
  }
  if (decision === undefined) {
    return { kind: "never-dispatched" };
  }
  return resolvedSince ? { kind: "resolved-since" } : { decision, kind: "current" };
}

/**
 * The refusal for an ask still WAITING ON THE OWNER, or `undefined` when nothing of theirs is outstanding.
 *
 * Sits beside {@link refusalForStaleDecision} because it is the same kind of rule — a fact about this ask
 * that no file the caller hands in can override — and it is deliberately EARLY, ahead of the answer form's
 * own parse: a turn that must not post has no business being told its form is malformed first.
 *
 * It is the mechanical half of the owner's rail: the bot never treats something as done that is not really
 * done, never marks it done as a cheap way to tick it off a list, because the owner returns to it and is
 * embarrassed in public. Answering here would delete the card carrying the
 * hourglass, post a reply, swap the reaction to a tick and write a terminal event — every surface saying
 * done at once, over a step the owner never did.
 *
 * It reads `blockedOnHuman` on the FOLD, which `slopweaver turn unblock` clears, rather than the ask's
 * `state`: a turn that blocked, was unblocked and resumed writes stages afterwards, so a state test would
 * pass an ask still genuinely waiting the moment anything at all happened after the block.
 *
 * A ledger that cannot be read refuses too (`UPSTREAM_REFUSED`, the store's own message): whether the owner still
 * owes a step cannot be told, and answering over an outstanding step is the embarrassment this rule exists to stop.
 *
 * @param askIdentity the ask this answer would post for
 * @param asks the ask lifecycle port
 * @param home the resolved state home
 * @returns the refusal, naming the way out, or `undefined` when this ask may be answered
 */
export async function refusalForBlockedOnHuman({
  askIdentity,
  asks,
  home,
}: {
  askIdentity: AskIdentity;
  asks: AskLifecyclePort;
  home: string;
}): Promise<TurnCommandError | undefined> {
  const captured = await capturedAskFor({ asks, channel: askIdentity.channel, home, messageTs: askIdentity.messageTs });
  if (captured.isErr()) {
    return TurnCommandErrors.upstreamRefused({ reasons: [captured.error.message] });
  }
  const blocked = captured.value?.blockedOnHuman;
  if (blocked === undefined) {
    return undefined;
  }
  return TurnCommandErrors.askBlockedOnHuman({ what: blocked.what });
}

/**
 * The one reason a direct-mode `--decision` file cannot be trusted for this ask, or `undefined` when it can
 * be — split out of `loadDirectInputs` to keep that function's branching under the complexity cap. A ledger that
 * cannot be read refuses (`UPSTREAM_REFUSED`): the decision's generation cannot be checked.
 *
 * @param askIdentity the ask this decision would answer
 * @param asks the ask lifecycle port
 * @param home the resolved state home
 * @param supplied the decision the caller handed `turn answer`
 * @returns the refusal reason, or `undefined` when the supplied decision is trustworthy
 */
export async function refusalForStaleDecision({
  askIdentity,
  asks,
  home,
  supplied,
}: {
  askIdentity: AskIdentity;
  asks: AskLifecyclePort;
  home: string;
  supplied: RespondDecision;
}): Promise<TurnCommandError | undefined> {
  const generation = await dispatchGenerationCheck({ askIdentity, asks, home });
  if (generation.isErr()) {
    return TurnCommandErrors.upstreamRefused({ reasons: [generation.error.message] });
  }
  if (generation.value.kind === "resolved-since") {
    return TurnCommandErrors.decisionUntrusted({ why: "resolved-since" });
  }
  if (generation.value.kind === "current" && !isDeepStrictEqual(generation.value.decision, supplied)) {
    return TurnCommandErrors.decisionUntrusted({ why: "decision-mismatch" });
  }
  return undefined;
}

/**
 * Whether the ask's exact message or its whole conversation is permanently ignored, logging which when it is. A
 * registry that cannot be read refuses as well, logged with the store's own message: an ignored ask must never be
 * answered because its registry was down.
 *
 * @param askIdentity the ask this answer would post for
 * @param askLedgers the ask ledgers, both ignore registries among them
 * @param home the resolved state home
 * @returns true when the entrance is ignored or cannot be checked (and already logged), false when it is open
 */
export async function ignoredEntranceRefused({
  askIdentity,
  askLedgers,
  home,
}: {
  askIdentity: AskIdentity;
  askLedgers: SlackAskLedgers;
  home: string;
}): Promise<boolean> {
  const ignoredAsks = await currentlyIgnoredAsks({ home, ignoredAsks: askLedgers.ignoredAsks });
  if (ignoredAsks.isErr()) {
    logger.error({ msg: `turn answer: refused — ${ignoredAsks.error.message}` });
    return true;
  }
  const ignoredConversations = await currentlyIgnoredConversations({
    home,
    ignoredConversations: askLedgers.ignoredConversations,
  });
  if (ignoredConversations.isErr()) {
    logger.error({ msg: `turn answer: refused — ${ignoredConversations.error.message}` });
    return true;
  }
  const ignoredVerdict = ignoredEntranceVerdict({
    askIdentity,
    ignoredAsks: ignoredAsks.value,
    ignoredConversations: ignoredConversations.value,
  });
  if (ignoredVerdict === undefined) {
    return false;
  }
  logger.error({
    msg:
      ignoredVerdict.kind === "ask"
        ? `turn answer: this exact ask is permanently ignored — ${askIdentity.channel}/${askIdentity.messageTs}`
        : `turn answer: this conversation is permanently ignored — ${askIdentity.channel}/${askIdentity.messageTs}`,
  });
  return true;
}
