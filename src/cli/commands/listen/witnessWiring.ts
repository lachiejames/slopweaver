/**
 * `listen`'s witness wiring: resolve the witnessed bots and open the thread snapshot at START (a typed refusal
 * before Socket Mode opens), then tap every live connection so witnessed messages reach stdout and `--queue`
 * as `{"kind":"witness",…}` lines.
 *
 * `--follow` only. A one-shot or deadline listener's stdout is ONE object a caller parses, so a witness line
 * there would break the very contract it shares a stream with; the loop that judges witness lines is the
 * continuous one (`skills/loop`). Outside `--follow` the configured bots are named as inert and nothing is
 * tapped.
 *
 * Two watches share the tap: a PEER bot's threads (`witnessBotHandles`) and this bot's OWN — a thread a person
 * tagged it in, which needs no configuration and is live whenever this bot's user id is known.
 */
import { err, ok, type Result } from "#lib/result.js";
import { logger } from "../../../lib/logger.js";
import { parseMentionEvent } from "../../../live/listen/mention.js";
import type { ListenLog } from "../../../live/listen/socket.js";
import type { ListenerCapturePort } from "../../../live/listen/supervise/ports.js";
import type { WitnessHandler } from "../../../live/listen/witness.js";
import type { WitnessIdentityError, WitnessStateError } from "../../../live/listen/witnessErrors.js";
import { loadResolvedWitnessBots, type ResolvedWitnessBot } from "../../../live/listen/witnessIdentity.js";
import { openWitnessGate, type WitnessGate, type WitnessStatePort } from "../../../live/listen/witnessStateStore.js";
import { createWitnessTap, type WitnessTapPolicy, witnessingConnection } from "../../../live/listen/witnessTap.js";
import type { WitnessJournalPort } from "../../../live/witness/journalStore.js";
import { threadStandDown } from "../../../live/witness/standDown.js";
import type { Profile } from "../../../profile.js";
import type { ListenDeps } from "./loop.js";

/** What a witnessing listener starts with: who it witnesses, and the durable thread snapshot. */
export interface WitnessSetup {
  readonly bots: readonly ResolvedWitnessBot[];
  readonly gate: WitnessGate;
  /** Whether a thread stood the bot down, read fresh off the witness journal each time it is asked. */
  readonly stoodDown: WitnessTapPolicy["stoodDown"];
}

/**
 * The tap's stand-down read over one home's witness journal.
 *
 * @param home the Slopweaver home
 * @param journal the witness journal port
 * @returns the predicate, answering the journal's read error as text
 */
export function journalStoodDown({
  home,
  journal,
}: {
  home: string;
  journal: WitnessJournalPort;
}): WitnessTapPolicy["stoodDown"] {
  return async ({ channel, threadTs }) =>
    (await journal.read({ home }))
      .map((events) => threadStandDown({ channel, events, threadTs }) !== undefined)
      .mapErr((error) => error.message);
}

/** The configured peer bots, resolved — none when no handle is configured. */
function resolvedPeers({
  home,
  profile,
}: {
  home: string;
  profile: Profile | null;
}): Result<readonly ResolvedWitnessBot[], WitnessIdentityError> {
  const handles = profile?.slackBot?.witnessBotHandles;
  if (handles === undefined || handles.length === 0) {
    return ok([]);
  }
  return loadResolvedWitnessBots({ handles, home });
}

/**
 * Resolve `slackBot.witnessBotHandles` and open the thread snapshot.
 *
 * The snapshot opens even with no peer configured: the bot's OWN watch — a thread a person tagged it in, where
 * it may later help unprompted — needs no handle. A corrupt snapshot refuses the start only when a PEER is
 * configured, the watch the operator asked for; with none it is warned and the own watch alone goes inert, so
 * an optional watch never stops the address path a tag needs.
 *
 * @param home the Slopweaver home
 * @param profile the parsed profile, or `null` when there is none
 * @param warn where an own watch gone inert is said, loudly
 * @param witnessJournal the witness journal port the stand-down read goes through
 * @param witnessState the witnessed-thread snapshot port
 * @returns the setup (its peer list possibly empty), `undefined` when the own watch went inert, or why the
 *   listener cannot start
 */
export async function loadWitnessSetup({
  home,
  profile,
  warn,
  witnessJournal,
  witnessState,
}: {
  home: string;
  profile: Profile | null;
  warn: (args: { line: string }) => void;
  witnessJournal: WitnessJournalPort;
  witnessState: WitnessStatePort;
}): Promise<Result<WitnessSetup | undefined, WitnessIdentityError | WitnessStateError>> {
  const bots = resolvedPeers({ home, profile });
  if (bots.isErr()) {
    return err(bots.error);
  }
  const gate = await openWitnessGate({ home, state: witnessState });
  if (gate.isErr()) {
    if (bots.value.length > 0) {
      return err(gate.error);
    }
    warn({
      line: `witness: own watch OFF — ${gate.error.message}; tags are still answered, unprompted help waits until the snapshot is repaired`,
    });
    return ok(undefined);
  }
  return ok({ bots: bots.value, gate: gate.value, stoodDown: journalStoodDown({ home, journal: witnessJournal }) });
}

/** What the run says it witnesses: the peers by handle, and the own watch when this bot's id is known. */
function witnessedNames({
  bots,
  selfUserId,
}: {
  bots: readonly ResolvedWitnessBot[];
  selfUserId: string | undefined;
}): string {
  const peers = bots.map((bot) => `every thread tagging @${bot.handle} (${bot.userId})`);
  const own = selfUserId === undefined ? [] : [`every thread a person tagged this bot (${selfUserId}) in`];
  return [...peers, ...own].join(", ");
}

/**
 * The live witness handler: one JSONL line on stdout, and the same line in the capture ledger when `--queue` is on —
 * the ledger first, so a crash between the two never loses the durable copy. A ledger that refuses the line is
 * narrated and the line still reaches stdout: the capture is a record, never the delivery.
 *
 * @param captures the capture ledger port, when `--queue` was given
 * @param home the Slopweaver home the captures are filed under
 * @param log where a refused capture is said
 * @param sink where the stdout line goes
 * @returns the handler
 */
export function witnessEmitter({
  captures,
  home,
  log,
  sink,
}: {
  captures: ListenerCapturePort | undefined;
  home: string;
  log: ListenLog;
  sink: (args: { line: string }) => void;
}): WitnessHandler {
  return async (line) => {
    const json = JSON.stringify(line);
    if (captures !== undefined) {
      const appended = await captures.append({ home, line: json });
      if (appended.isErr()) {
        log({ line: `witness: the capture ledger refused a line — ${appended.error.message}` });
      }
    }
    sink({ line: json });
  };
}

/**
 * Tap the listener's connections for witnessing, when a setup exists and the listener follows.
 *
 * @param deps the assembled live seams
 * @param follow whether the listener stays connected (`--follow`)
 * @param progressLog where the narration goes
 * @param captures the capture ledger port, when `--queue` was given
 * @param home the Slopweaver home the captures are filed under
 * @param witness the setup, or `undefined` when it was never read (a one-shot listener)
 * @returns the seams, every opened connection tapped — or unchanged when there is nothing to witness
 */
export function withWitnessTap({
  captures,
  deps,
  follow,
  home,
  progressLog,
  witness,
}: {
  captures: ListenerCapturePort | undefined;
  deps: ListenDeps;
  follow: boolean;
  home: string;
  progressLog: ListenLog;
  witness: WitnessSetup | undefined;
}): ListenDeps {
  const { scope, selfBotId, selfUserId, threadReplyChannels } = deps;
  if (witness === undefined || (witness.bots.length === 0 && selfUserId === undefined)) {
    return deps;
  }
  const named = witnessedNames({ bots: witness.bots, selfUserId });
  if (!follow) {
    progressLog({ line: `witness: ${named} — inert, witnessing runs under --follow only` });
    return deps;
  }
  progressLog({
    line: `witness: ${named} — witnessed silently, each message there becomes a {"kind":"witness"} line; nothing is posted from here`,
  });
  const tap = createWitnessTap({
    policy: {
      gate: witness.gate,
      handler: witnessEmitter({
        captures,
        home,
        log: progressLog,
        sink: ({ line }) => {
          logger.out({ line });
        },
      }),
      isAddress: ({ event }) =>
        parseMentionEvent({ enabledChannels: threadReplyChannels, event, selfBotId, selfUserId }).isOk(),
      log: progressLog,
      scope,
      selfBotId,
      selfUserId,
      stoodDown: witness.stoodDown,
      witnessUserIds: witness.bots.map((bot) => bot.userId),
    },
  });
  return {
    ...deps,
    openConnection: async (args) => {
      const connection = await deps.openConnection(args);
      return connection === undefined ? undefined : witnessingConnection({ connection, tap });
    },
  };
}
