/**
 * The guard every `/api/talk/call/[id]/*` route puts in front of itself: a console press, a bounded JSON body,
 * and a call that is live under that id. One copy, for the reason `consolePress.ts` gives for being one — and its
 * first half on its own for a route that finds its call without an id (`/api/talk/typed-in`).
 */
import { type Bag, isBag } from "./bag";
import { refuseUnlessConsolePress } from "./consolePress";
import { conversationById, type HeldConversationRef, planCallById } from "./talkCallRegistry";
import type { PlanCall } from "./talkPlanCall";

/** Why a plan-call route refuses a typed conversation whose provider's tools run in its own card, never the page. */
export const NO_PAGE_TOOLS = "this Claude conversation exposes no client tools; its tools run in its own visible card";

/** A refusal, with the status to answer it. */
interface RequestRefusal {
  readonly refused: string;
  readonly status: number;
}

/**
 * Read a console press's bounded JSON object body, or say why not with the status to answer.
 *
 * @param request the press
 * @param maxBytes the largest body this route takes
 * @returns the body, or the refusal
 */
export async function readConsoleBody({
  request,
  maxBytes,
}: {
  request: Request;
  maxBytes: number;
}): Promise<{ readonly body: Bag } | RequestRefusal> {
  const press = refuseUnlessConsolePress({ request });
  if (press !== undefined) {
    return { refused: press, status: 403 };
  }
  const raw = await request.text();
  if (raw.length > maxBytes) {
    return {
      refused: `the body is ${String(raw.length)} bytes; this route takes up to ${String(maxBytes)}`,
      status: 413,
    };
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { refused: "the body is not JSON", status: 400 };
  }
  if (!isBag(body)) {
    return { refused: "the body is not a JSON object", status: 400 };
  }
  return { body };
}

/**
 * Read a plan-call route's request — a claim, an answer, a voice-only act — or say why not with the status to answer.
 * A typed conversation held with no plan call behind it is refused 409: its tools run in its own card, so nothing of
 * the page's tool machinery may reach it.
 *
 * @param request the press
 * @param id the call id from the path
 * @param maxBytes the largest body this route takes
 * @returns the live call and the body, or the refusal
 */
export async function readCallRequest({
  request,
  id,
  maxBytes,
}: {
  request: Request;
  id: string;
  maxBytes: number;
}): Promise<{ readonly call: PlanCall; readonly body: Bag } | RequestRefusal> {
  const read = await readConsoleBody({ maxBytes, request });
  if ("refused" in read) {
    return read;
  }
  const call = planCallById({ id });
  if (call !== undefined) {
    return { body: read.body, call };
  }
  if (conversationById({ id }) !== undefined) {
    return { refused: NO_PAGE_TOOLS, status: 409 };
  }
  return { refused: `no plan call is live under ${id}; it ended, or this server restarted`, status: 404 };
}

/**
 * Refuse a page-tool write anchored to a conversation whose tools never reach the page: a draft edit names its call
 * as `talk-call:<call>#<turn>` rather than in its path, so it cannot go through {@link readCallRequest}, and a call
 * held with no plan call behind it — the Claude arm — never asked for one.
 *
 * @param anchor the write's anchor, already checked as `talk-call:<call>#<turn>`
 * @returns the 409 refusal, or `undefined` when the anchor names no such conversation
 */
export function refuseAnchorWithoutPageTools({ anchor }: { anchor: string }): RequestRefusal | undefined {
  const id = anchor.slice("talk-call:".length, anchor.indexOf("#"));
  if (conversationById({ id }) === undefined || planCallById({ id }) !== undefined) {
    return undefined;
  }
  return { refused: NO_PAGE_TOOLS, status: 409 };
}

/**
 * Read a conversation route's request — the event stream, a typed send — for any live conversation, whichever
 * provider holds it, or say why not with the status to answer.
 *
 * @param request the press
 * @param id the conversation id from the path
 * @param maxBytes the largest body this route takes
 * @returns the live conversation and the body, or the refusal
 */
export async function readConversationRequest({
  request,
  id,
  maxBytes,
}: {
  request: Request;
  id: string;
  maxBytes: number;
}): Promise<{ readonly conversation: HeldConversationRef; readonly body: Bag } | RequestRefusal> {
  const read = await readConsoleBody({ maxBytes, request });
  if ("refused" in read) {
    return read;
  }
  const conversation = conversationById({ id });
  if (conversation === undefined) {
    return { refused: `no plan call is live under ${id}; it ended, or this server restarted`, status: 404 };
  }
  return { body: read.body, conversation };
}
