/**
 * Which card a `read_card` or `open_card` key names on one read of the cards, or the refusal the model hears instead:
 * a key that is blank or longer than any card's, a settled act, or a key no loaded register answers to. The record
 * answers first; only `read_card`, for the card the owner has open, falls back to the Queue on screen when the record
 * missed a register its rows are built from, and says it did (`READ_FROM_SCREEN`). Pure, and its
 * own file so `./openCardRun.ts` stays under the line cap; every refusal here speaks the key and the unread sources
 * back inside the tool cap.
 */
import { type CardToolPlan, cardToolPlan, NO_ALIGNMENT_CARDS } from "../../lib/cardToolPlan";
import { openKeyOf } from "../../lib/pageVoice";
import { onQueuePath } from "../../lib/queueScreenVoice";
import type { UnreadSource } from "../../lib/talkActionItems";
import { unreadClause } from "../../lib/unreadFit";
import { withRecordUnread } from "../../lib/voiceRecordQueue";
import { OPEN_PARAM } from "../../lib/workContext";
import { TOOL_OUTPUT_MAX } from "../live/talkSession";
import type { OpenCardRan, VoiceCards } from "./openCardRun";

/**
 * The longest key a card tool reads, in UTF-8 bytes. A key is a kind and a register's own id, and a hand step's id can
 * run to hundreds of characters, so this is generous; a refusal speaking it back beside the unread clause's 2 KiB
 * still sits far inside the 24 KiB tool cap.
 */
const CARD_KEY_MAX_BYTES = 4096;

/**
 * A refusal the call answers with, carrying nothing it opened.
 *
 * @param why the sentence the voice hears
 * @param detail the console window's short line
 * @returns the refusal
 */
function refusalOf({ why, detail }: { why: string; detail: string }): OpenCardRan {
  return { answer: { refused: why }, detail, partialFailures: [], readText: false, refused: true };
}

/**
 * The key a call names, or why it is refused before any card is read: blank, or longer than any card's, since every
 * refusal past this point speaks the key back.
 *
 * @param key the model's `key` argument, as it arrived
 * @returns the key, or the refusal
 */
export function cardKeyOf({ key }: { key: unknown }): { readonly key: string } | { readonly refusal: OpenCardRan } {
  if (typeof key !== "string" || key.trim() === "") {
    const why = "key must be the item's key from action_items or read_page, such as ask:<slug>";
    return { refusal: refusalOf({ detail: "no key", why }) };
  }
  const bytes = new TextEncoder().encode(key).length;
  if (bytes > CARD_KEY_MAX_BYTES) {
    const why = `key is ${String(bytes)} bytes, longer than any card's key; use the key from action_items`;
    return { refusal: refusalOf({ detail: "key too long", why }) };
  }
  return { key };
}

/**
 * What `read_card` answers beside a card it read off the Queue on screen, never off the record: the voice must not
 * take it for the whole record's word. The sources the record missed are named beside it in `unread`.
 */
export const READ_FROM_SCREEN =
  "read as the Queue on screen draws it, because the fresh read of the owner's Queue missed a source its cards are built from; the sources it missed are in unread";

/** A resolved card, and the sentence saying it was read off the screen — `undefined` when the record answered. */
export interface DrawnPlan {
  readonly plan: CardToolPlan;
  readonly readFrom: string | undefined;
}

/**
 * The card the console's address has open on the Queue: exactly one `?open=` holding a key's shape, on `/queue`.
 *
 * @param fromPath the console's path and query
 * @returns the open key, or `undefined` off the Queue or with no single well-formed one
 */
export function openQueueKeyOf({ fromPath }: { fromPath: string }): string | undefined {
  const cut = fromPath.indexOf("?");
  if (cut === -1 || !onQueuePath({ path: fromPath })) {
    return undefined;
  }
  const opens = new URLSearchParams(fromPath.slice(cut)).getAll(OPEN_PARAM);
  if (opens.length !== 1) {
    return undefined;
  }
  return openKeyOf({ open: opens[0] });
}

/**
 * The card the owner has open, read off the Queue on screen, when the record cannot answer for it. Three things must
 * hold, each on its own: the record read missed a register a Queue row is built from (`recordRowsPartial`), the
 * console's address has one card open on the Queue, and the key named and that open key resolve to the SAME row on
 * screen — the screen's whole Queue is never read this way, only the card in front of the owner. Queue rows alone,
 * with nothing recently left and no Alignment act, so a screen row never stands in for either.
 *
 * @param cards one read of what the voice can see
 * @param key the key the model named
 * @returns the plan read off the screen, or `undefined` when any condition fails
 */
function screenPlanOf({ cards, key }: { cards: VoiceCards; key: string }): CardToolPlan | undefined {
  const open = openQueueKeyOf({ fromPath: cards.fromPath });
  if (!cards.recordRowsPartial || open === undefined) {
    return undefined;
  }
  const { fromPath, screenRows } = cards;
  const resolve = (one: string): CardToolPlan | undefined =>
    cardToolPlan({ alignment: NO_ALIGNMENT_CARDS, fromPath, key: one, recentlyLeft: [], rows: screenRows });
  const named = resolve(key);
  if (named === undefined || resolve(open)?.key !== named.key) {
    return undefined;
  }
  return named;
}

/**
 * The card a key resolves to on one read of the cards, or the refusal naming why none does.
 *
 * @param cards one read of what the voice can see
 * @param key the key the model named
 * @param screenRead whether the call may read the card the owner has open off the screen (`read_card` only): it
 *   moves nothing, while `open_card` would move the console and open pages off a row the record does not hold
 * @returns the plan and where it was read from, or the refusal
 */
export function drawnCard({
  cards,
  key,
  screenRead,
}: {
  cards: VoiceCards;
  key: string;
  screenRead: boolean;
}): DrawnPlan | { readonly refusal: OpenCardRan } {
  const { alignment, rows, recentlyLeft, unread, fromPath } = cards;
  const plan = cardToolPlan({ alignment, fromPath, key, recentlyLeft, rows });
  if (plan !== undefined) {
    return { plan, readFrom: undefined };
  }
  // An act a press in any window settled is withheld, and said to be settled, never absent.
  if (alignment.settled.includes(key)) {
    return { refusal: settledRefusal({ key, unread }) };
  }
  const screen = screenRead ? screenPlanOf({ cards, key }) : undefined;
  if (screen !== undefined) {
    return { plan: screen, readFrom: READ_FROM_SCREEN };
  }
  // Unloaded registers could hold it, so the answer says which instead of claiming no such card exists.
  let why = `no card on the owner's Queue or Alignment page, nor recently off it, answers to ${key}`;
  if (unread.length > 0) {
    why = `${key} is not among what has loaded; still unread: ${unreadClause({ unread })}`;
  }
  return { refusal: refusalOf({ detail: `${key} not found`, why }) };
}

/**
 * The answer for a key that names an Alignment act the owner has already settled. The settle rests on the owner's own
 * press, but the record read beside it may still be partial, so every source it could not read is named.
 *
 * @param key the key the model named
 * @param unread every source the tool's card reads could not read
 * @returns the refusal, saying it is settled rather than absent
 */
function settledRefusal({ key, unread }: { key: string; unread: readonly UnreadSource[] }): OpenCardRan {
  return {
    answer: withRecordUnread({ answer: { refused: settledWhy({ key }) }, capBytes: TOOL_OUTPUT_MAX, unread }),
    detail: `${key} settled`,
    partialFailures: [],
    readText: false,
    refused: true,
  };
}

/**
 * Why a settled act is refused, in the words the voice hears.
 *
 * @param key the settled key
 * @returns the sentence
 */
export function settledWhy({ key }: { key: string }): string {
  return `${key} is an Alignment act the owner has already settled, so it is no longer open`;
}
