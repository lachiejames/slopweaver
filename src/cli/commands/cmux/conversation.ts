/**
 * The Messenger's three `cmux` paths into a Claude card the desktop app hosts — `send --message-id`, `stop --turn-id`
 * and `follow` — over the app's conversation requests (`../../../sessionHarness/appConversation.ts`). The card is a
 * session the owner can see and interrupt as it runs (rule 2); these verbs type the owner's turn into it, stop that
 * turn, and read its answer back as it streams. Each prints JSON, one object per line, because its reader is the
 * Messenger page's adapter rather than a person.
 *
 * A turn and a stop act on the OWNER's conversation, so both refuse a caller inside any session before the turn
 * request is sent: a session reports to the supervisor, and the supervisor's own box is never the Messenger. A follow
 * reads only, so it asks nothing of its caller.
 */
import { logger } from "../../../lib/logger.js";
import {
  type AppConversationError,
  appSessionIdOf,
  conversationCallerRefusal,
  followAppConversation,
  readAppConversationHistory,
  startAppConversationTurn,
  stopAppConversationTurn,
} from "../../../sessionHarness/appConversation.js";
import { APP_SOCKET_ROOT, type AppTransport, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import { isClientTurnId, isConversationCursor, isConversationText } from "../../../sessionHarness/conversationWire.js";
import { parseAddressedHarnessFlag } from "../../../sessionHarness/harnessChoice.js";
import { resolveMessageCaller } from "../../../sessionHarness/messageArrowGuard.js";
import { detectSupervisorSession } from "../../../supervisor/session.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import type { ParsedFlags } from "../../parseFlags.js";
import { type CmuxVerb, cmuxUsage, parseCmuxVerb, stringFlag } from "./core.js";

/**
 * Why a conversation path's flags cannot run, or no lines when they can: it is the app's alone, and it takes none of
 * the flags that steer a typed-in line.
 *
 * @param verb the verb the path belongs to, named in each line
 * @param parsed the verb's parsed flags
 * @param foreign the flags this path does not take, as they appear on the command line
 * @returns the refusal's lines, empty when the flags can run
 * @internal exported for its unit test
 */
export function conversationFlagRefusal({
  verb,
  parsed,
  foreign,
}: {
  verb: CmuxVerb;
  parsed: ParsedFlags;
  foreign: readonly string[];
}): readonly string[] {
  const harness = parseAddressedHarnessFlag({ value: stringFlag({ name: "harness", parsed }) });
  if (harness.isErr()) {
    return [`cmux ${verb}: ${harness.error}`, cmuxUsage({ verb })];
  }
  if (harness.value !== "app") {
    return [`cmux ${verb}: a Messenger conversation lives only in a desktop app card, so pass --harness app`];
  }
  const passed = foreign.filter((flag) => parsed.values[flag.slice("--".length)] !== undefined);
  if (passed.length > 0) {
    return [`cmux ${verb}: a Messenger conversation takes none of ${passed.join(", ")}`, cmuxUsage({ verb })];
  }
  return [];
}

/** Print one failed conversation request as the verb's error line, and say which exit it is. */
function failedWith({ verb, error }: { verb: CmuxVerb; error: AppConversationError }): number {
  logger.error({ msg: `cmux ${verb}: ${error.message}` });
  return EXIT_ERROR;
}

/** Refuse a caller inside any session, the one check a turn and a stop share. */
async function ownerOnly({
  verb,
  transport,
}: {
  verb: CmuxVerb;
  transport: AppTransport;
}): Promise<number | undefined> {
  const refused = conversationCallerRefusal({
    caller: await resolveMessageCaller({ env: process.env, transport }),
    detection: detectSupervisorSession({ env: process.env }),
  });
  if (refused === undefined) {
    return undefined;
  }
  return failedWith({ error: refused, verb });
}

/**
 * `cmux send --message-id <key> --harness app --workspace <handle> <text>`: open the owner's turn in a Messenger card.
 * A retry under the same key answers the turn already accepted, never a second one.
 *
 * @param parsed the send verb's parsed flags, the text already checked present
 * @param handle the card's handle
 * @param clientTurnId the caller's key for the turn
 * @param text what the owner typed
 * @returns the process exit code
 */
export async function sendConversationTurn({
  parsed,
  handle,
  clientTurnId,
  text,
}: {
  parsed: ParsedFlags;
  handle: string;
  clientTurnId: string;
  text: string;
}): Promise<number> {
  const refused = conversationFlagRefusal({
    foreign: ["--delivery", "--home", "--interrupt", "--surface"],
    parsed,
    verb: "send",
  });
  if (refused.length > 0) {
    for (const line of refused) {
      logger.error({ msg: line });
    }
    return EXIT_USAGE;
  }
  if (!isClientTurnId(clientTurnId) || !isConversationText(text)) {
    logger.error({ msg: "cmux send: --message-id must be 1–200 characters and the text 1–16000, not only spaces" });
    return EXIT_USAGE;
  }
  const transport = socketAppTransport({ root: APP_SOCKET_ROOT });
  const notOwner = await ownerOnly({ transport, verb: "send" });
  if (notOwner !== undefined) {
    return notOwner;
  }
  const started = await startAppConversationTurn({
    clientTurnId,
    sessionId: appSessionIdOf({ handle }),
    text,
    transport,
  });
  if (started.isErr()) {
    return failedWith({ error: started.error, verb: "send" });
  }
  logger.out({ line: JSON.stringify({ clientTurnId, ...started.value }) });
  return EXIT_OK;
}

/**
 * `cmux stop --turn-id <id> --harness app <handle>`: stop the Messenger card's running turn, leaving the card open.
 *
 * @param parsed the stop verb's parsed flags
 * @param handle the card's handle
 * @param turnId the turn to stop
 * @returns the process exit code
 */
export async function stopConversationTurn({
  parsed,
  handle,
  turnId,
}: {
  parsed: ParsedFlags;
  handle: string;
  turnId: string;
}): Promise<number> {
  const refused = conversationFlagRefusal({ foreign: ["--surface", "--why"], parsed, verb: "stop" });
  if (refused.length > 0) {
    for (const line of refused) {
      logger.error({ msg: line });
    }
    return EXIT_USAGE;
  }
  const transport = socketAppTransport({ root: APP_SOCKET_ROOT });
  const notOwner = await ownerOnly({ transport, verb: "stop" });
  if (notOwner !== undefined) {
    return notOwner;
  }
  const stopped = await stopAppConversationTurn({ sessionId: appSessionIdOf({ handle }), transport, turnId });
  if (stopped.isErr()) {
    return failedWith({ error: stopped.error, verb: "stop" });
  }
  logger.out({ line: JSON.stringify({ disposition: stopped.value, turnId }) });
  return EXIT_OK;
}

/**
 * The cursor `--after` names, 0 when absent.
 *
 * @param value the flag's raw value
 * @returns the cursor, or `undefined` for a value that is not a whole number from 0
 * @internal exported for its unit test
 */
export function followCursorOf({ value }: { value: string | undefined }): number | undefined {
  if (value === undefined) {
    return 0;
  }
  const cursor = /^\d+$/u.test(value) ? Number(value) : Number.NaN;
  return isConversationCursor(cursor) ? cursor : undefined;
}

/**
 * What `cmux follow`'s flags ask for, or every reason they cannot run.
 *
 * @param parsed the follow verb's parsed flags
 * @returns the card's session id, the cursor and whether to print history once; or the refusal's lines
 * @internal exported for its unit test
 */
export function followAskOf({
  parsed,
}: {
  parsed: ParsedFlags;
}):
  | { readonly kind: "ask"; readonly sessionId: string; readonly after: number; readonly history: boolean }
  | { readonly kind: "refused"; readonly lines: readonly string[] } {
  const refused = conversationFlagRefusal({ foreign: [], parsed, verb: "follow" });
  const [handle, ...extra] = parsed.positionals;
  const afterFlag = stringFlag({ name: "after", parsed });
  const after = followCursorOf({ value: afterFlag });
  const history = parsed.values["history"] === true;
  const oneHandle = handle !== undefined && extra.length === 0;
  const lines = [
    ...refused,
    ...(oneHandle ? [] : ["cmux follow: name exactly one app session handle"]),
    ...(after === undefined ? ["cmux follow: --after is the last seq you hold, a whole number from 0"] : []),
    ...(history && afterFlag !== undefined
      ? ["cmux follow: --history reads everything held, so it takes no --after"]
      : []),
  ];
  if (lines.length > 0 || handle === undefined || after === undefined) {
    return { kind: "refused", lines: [...lines, cmuxUsage({ verb: "follow" })] };
  }
  return { after, history, kind: "ask", sessionId: appSessionIdOf({ handle }) };
}

/**
 * Run `cmux follow`: every event a Messenger card's conversation holds past `--after`, one JSON object per line, as it
 * streams, until the conversation closes; `--history` prints what is held once and exits.
 *
 * @param argv the full process argv
 * @returns the process exit code
 */
export async function runCmuxFollow(argv: readonly string[]): Promise<number> {
  const parsed = parseCmuxVerb({ argv, verb: "follow" });
  if (typeof parsed === "number") {
    return parsed;
  }
  const ask = followAskOf({ parsed });
  if (ask.kind === "refused") {
    for (const line of ask.lines) {
      logger.error({ msg: line });
    }
    return EXIT_USAGE;
  }
  const { after, history, sessionId } = ask;
  const transport = socketAppTransport({ root: APP_SOCKET_ROOT });
  if (history) {
    const held = await readAppConversationHistory({ sessionId, transport });
    if (held.isErr()) {
      return failedWith({ error: held.error, verb: "follow" });
    }
    logger.out({ line: JSON.stringify(held.value) });
    return EXIT_OK;
  }
  const followed = await followAppConversation({
    after,
    emit: (item) => {
      logger.out({ line: JSON.stringify(item) });
    },
    sessionId,
    transport,
  });
  if (followed.isErr()) {
    return failedWith({ error: followed.error, verb: "follow" });
  }
  return EXIT_OK;
}

export const cmuxFollowCommand = defineCommand({ run: runCmuxFollow });
