/**
 * Is this Claude Code session a bot turn right now, and for whose ask? The state read behind the bot-turn
 * live-write guard (`./botLiveWriteGuardRunner.ts`).
 *
 * ## What it reads, and why those two stores
 *
 * The same pair `../cli/commands/github/answerFirstGate.ts` reads, for the same reason: the `slack-asks` ledger
 * says which asks still hold an unsuperseded dispatch and WHO asked each one, and the per-ask worker-session row
 * (`../live/turn/workerSessionStore.ts#currentGenerationWorkerSession`) says which visible session is holding it —
 * generation-bound by `leaseExpiresAt`, so a row an earlier dispatch of the same ask left behind never matches this
 * one. The hook payload's own `session_id` is the key.
 *
 * ## The blind spot, stated rather than discovered
 *
 * A worker announces itself from `turn resume` and `turn status`. An INLINE turn — the loop answering in its
 * own session — writes no record, and neither does a worker that ran neither verb, so both read as not a bot
 * turn here. The alternative key, the worker's `cwd`, would match every session in the dispatcher's own
 * checkout (`answerFirstGate.ts` measured why). A tripwire that misses is `AGENTS.md` rule 3's shape: a block
 * confirms you were wrong; its absence means nothing.
 *
 * ## Absent is no bot turn; a store that cannot answer is NOT
 *
 * An empty ledger, or an ask with no worker row, folds to not a bot turn. A store that cannot be reached, or a
 * worker row that will not read, answers `unreadable`, which the guard HOLDS on: read as empty, an unreadable log once
 * turned a colleague's live bot turn into no bot turn and let its migration through. A torn ledger LINE is the same
 * case one level down — it may be the very dispatch — and holds only a session some worker row names (the indexed
 * `findBySessionId` lookup), so an old torn line never reaches the owner's own sessions. Holding costs little,
 * because it is asked only after a command already classified as a live write. A row deleted or rewritten by a
 * process on this machine still reads as no bot turn — that is tampering, not drift, and this guard is a tripwire
 * against an honest mistake, never a fence against it.
 */
import { askIdentityOf } from "../live/ask/identity.js";
import { foldAskLifecycle, parseAskLifecycleLog } from "../live/ask/lifecycle.js";
import type { TurnStores } from "../live/turn/ports.js";

/** One ask this session is the dispatched worker for. */
export interface BotTurnAsk {
  readonly channel: string;
  readonly messageTs: string;
  /** The Slack user who asked — the one fact that decides whether the owner's explicit ask can open the hatch. */
  readonly askerUserId: string;
  /** What was asked, when the capture recorded it. */
  readonly text: string | undefined;
}

/**
 * Whether the session is a bot turn. A list rather than one ask, because one visible session can hold more
 * than one live dispatch, and the hatch opens only when EVERY one of them is the owner's.
 */
export type BotTurnAskMatch =
  | { readonly kind: "not-bot-turn" }
  | { readonly kind: "unreadable"; readonly what: string }
  | { readonly kind: "bot-turn"; readonly asks: readonly [BotTurnAsk, ...BotTurnAsk[]] };

/**
 * Whether ANY worker row names this session, current or not — or the lookup cannot answer, which counts as naming
 * it. Asked only when the ask ledger has a line that will not parse: the line may be the very dispatch that makes
 * this session a bot turn, so a session some worker row names holds, while one no row names — the owner's own, a
 * fleet seat — never meets an old torn line.
 *
 * @param home the state home
 * @param sessionId the session to look up
 * @param stores the turn stores
 * @returns whether the session is, or may be, a named worker
 */
async function namedAsWorker({
  home,
  sessionId,
  stores,
}: {
  home: string;
  sessionId: string;
  stores: TurnStores;
}): Promise<boolean> {
  const found = await stores.turnRecords.workerSessions.findBySessionId({ home, sessionId });
  return found.isErr() || found.value.length > 0;
}

/**
 * The asks this session is the dispatched, announced worker for.
 *
 * @param home the resolved state home the stores are selected under
 * @param sessionId the PreToolUse payload's `session_id`
 * @param stores the turn records and the ask ledgers
 * @returns every matched ask, `not-bot-turn`, or the first store (or ledger line) that cannot answer
 */
export async function botTurnAskForSession({
  home,
  sessionId,
  stores,
}: {
  home: string;
  sessionId: string;
  stores: TurnStores;
}): Promise<BotTurnAskMatch> {
  const text = await stores.askLedgers.asks.readAll({ home });
  if (text.isErr()) return { kind: "unreadable", what: text.error.message };
  const parsed = parseAskLifecycleLog({ text: text.value });
  if (parsed.unreadable.length > 0 && (await namedAsWorker({ home, sessionId, stores }))) {
    return { kind: "unreadable", what: `the slack-asks ledger line ${parsed.unreadable.join(", ")}` };
  }
  // Loaded here, never at the top: its module reaches the store client and through it the integration registry, and
  // this file sits on the `PreToolUse` hook's eager path (`unit/integrations/manifestLaziness.test.ts`).
  const { currentGenerationWorkerSession } = await import("../live/turn/workerSessionStore.js");
  const asks: BotTurnAsk[] = [];
  for (const entry of foldAskLifecycle({ events: parsed.events }).values()) {
    if (entry.activeDispatch === undefined) continue;
    const askIdentity = askIdentityOf({ source: entry });
    const worker = await currentGenerationWorkerSession({ askIdentity, home, stores });
    if (worker.isErr()) return { kind: "unreadable", what: worker.error.message };
    if (worker.value?.sessionId !== sessionId) continue;
    asks.push({ askerUserId: entry.userId, channel: entry.channel, messageTs: entry.messageTs, text: entry.text });
  }
  const [first, ...rest] = asks;
  return first === undefined ? { kind: "not-bot-turn" } : { asks: [first, ...rest], kind: "bot-turn" };
}
