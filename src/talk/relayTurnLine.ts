/**
 * The one line a relay types into the supervisor's chat (`./supervisorDelivery.ts` types it): the slug first, the
 * owner's words next, then what they answered, the call a typed steer follows, the picture and where to verify, bounded
 * under `RELAY_INLINE_MAX_CHARS` so it always pastes whole. Pure: every guard on WHERE it is typed is the delivery's.
 */
import { RELAY_INLINE_MAX_CHARS } from "../cmux/relayFile.js";
import type { AnswerContext } from "./answerContext.js";
import { normaliseTyped } from "./relayAskText.js";
import { relayLineHead, relayLineVerify } from "./relayLine.js";
import { answerClause, cutField, LINE_SLUG_CHARS, typeable } from "./relayLineAnswer.js";
import type { RelayPicture } from "./relayPicture.js";
import { droppedReadingWhy } from "./relayReadSources.js";
import type { SteerCallContext } from "./steerCallContext.js";

/** The part of a relay turn the line is built from. */
export interface RelayLineInput {
  readonly slug: string;
  readonly heard: string;
  /** Whether {@link heard} was relayed while a stretch of speech was still open; the line says so. */
  readonly heardTailCut?: boolean;
  readonly words: string;
  /** What the voice read after the owner spoke; non-empty means its reading was dropped and the line says so. */
  readonly readsAfter: readonly string[];
  /** Whether a first relay of this turn was refused and this one carries the owner's words alone; the line says so. */
  readonly wordsAlone: boolean;
  /** Whether the owner typed the steer on the console, where `heard` is their typed words; the line says typed, not said. */
  readonly typed: boolean;
  /** The frame of the owner's screen or the image they attached, whose path the line carries so the chair opens it. */
  readonly picture: RelayPicture;
  /** For a typed steer, what the owner said on a call that the chair has not read; the line names it. */
  readonly callContext: SteerCallContext;
  /**
   * What the relay read out of the owner's words for a held draft or the card on screen (`./relayChannelSteer.ts`),
   * placed before them so a cut never takes it: a steer to a channel can be the END of the owner's words, and the
   * line's cut would drop it.
   */
  readonly lead?: string | undefined;
  /**
   * What the owner's words answered: the voice's turn before them and the verdict the relay stored
   * (`./answerContext.ts`). A bare yes read without the "Needs more info here too?" it answered is how the chair could
   * approve a draft the owner had sent back, so the line always carries the verdict, and the voice's turn in the room
   * the owner's words leave.
   */
  readonly answer: AnswerContext;
}

/**
 * The longest line this module composes: {@link RELAY_INLINE_MAX_CHARS} counts the newline `sendLine` appends, so the
 * line itself is one shorter, and a line of exactly that bound would split on paste (`pastesWhole`).
 */
const LINE_MAX_CHARS = RELAY_INLINE_MAX_CHARS - 1;

/** The most characters a lead takes on the line, so the owner's words always keep room. */
const RELAY_LEAD_MAX_CHARS = 240;

/**
 * The one line typed into the supervisor's chat for a relay: the slug first, the owner's words next, then — for a typed
 * steer — the call it follows, then the picture to open and where to verify — bounded so it always pastes whole.
 * The picture's path, the verify pointer and what the owner's words answered — the verdict, and where the voice's turn is —
 * always survive, because a path cut short opens nothing and a yes without its question is misread; the owner's words come
 * next, cut at the end and marked; the voice's turn is quoted in the room they leave; the call's quotes take only the room left, cut from the front so the newest
 * words stay, and are dropped whole rather than shown as a fragment.
 *
 * @param turn the relay's slug, the owner's transcribed or typed words, the voice's reading, the reads after the owner, the
 *   picture and the call a typed steer follows
 * @returns the line, at most {@link LINE_MAX_CHARS} characters
 */
export function relayTurnLine({ turn }: { turn: RelayLineInput }): string {
  const slug = cutField({ max: LINE_SLUG_CHARS, text: turn.slug });
  const head = `${relayLineHead({ slug })}${leadClause({ lead: turn.lead })}`;
  const { dropped, droppedShort } = droppedReading({ turn });
  const verify = relayLineVerify({ slug });
  let answer = answerClause({ answer: turn.answer, typed: turn.typed });
  let tail = `${dropped} — ${linePicture({ picture: turn.picture, typed: turn.typed })}${verify}`;
  // A picture path or a list of reads that leaves the owner's words no room is named by the row instead, so every part of
  // the tail is a fixed phrase but the slug, and the line stays bounded. Then, still short of
  // room, the answer drops its reason: the owner's words outrank why no voice turn was named.
  if (head.length + answer.fixed.length + tail.length > LINE_MAX_CHARS - MIN_BODY_ROOM) {
    tail = `${droppedShort} — ${shortPicture({ picture: turn.picture, typed: turn.typed })}${verify}`;
  }
  if (head.length + answer.fixed.length + tail.length > LINE_MAX_CHARS - MIN_BODY_ROOM) {
    answer = { fixed: answer.short, quoted: () => answer.short, short: answer.short };
  }
  let body = lineBody({ turn });
  let context = turn.typed ? callClause({ context: turn.callContext }) : { fixed: "", quotes: "" };
  // The verdict and where the voice's turn is ride always: a cut of the owner's words is marked and the turn record carries
  // every one, while a yes with no question beside it is the misreading this clause exists for.
  // The owner's words outrank the call clause: where the clause would cost them a single character, it is left out.
  const roomBeside = LINE_MAX_CHARS - head.length - answer.fixed.length - tail.length;
  if (body.length > roomBeside - context.fixed.length) {
    context = { fixed: "", quotes: "" };
  }
  const room = roomBeside - context.fixed.length;
  if (body.length > room) {
    body = `${body.slice(0, Math.max(0, room - 2))} …`;
  }
  // The voice's own words take the room the owner's leave before the call's quotes do: they are what the owner's words answered.
  const answered = answer.quoted({ room: answer.fixed.length + room - body.length });
  const quotes = fittedQuotes({
    quotes: context.quotes,
    room: room - body.length - (answered.length - answer.fixed.length),
  });
  return `${head}${body}${answered}${context.fixed}${quotes}${tail}`;
}

/** The lead as the line opens on it, cut to {@link RELAY_LEAD_MAX_CHARS}, or nothing. */
function leadClause({ lead }: { lead: string | undefined }): string {
  if (lead === undefined || lead === "") {
    return "";
  }
  const text = typeable({ text: lead });
  if (text.length <= RELAY_LEAD_MAX_CHARS) {
    return `${text} — `;
  }
  return `${text.slice(0, RELAY_LEAD_MAX_CHARS - 2)} … — `;
}

/** Why the voice's reading is not on the line, in full and in the fixed phrase a long tail falls back to. */
function droppedReading({ turn }: { turn: RelayLineInput }): { dropped: string; droppedShort: string } {
  if (turn.heard !== "" && turn.wordsAlone) {
    const dropped =
      " — voice reading not carried (a first relay was refused): act only if the owner's words are a steer";
    return { dropped, droppedShort: dropped };
  }
  if (turn.heard !== "" && turn.readsAfter.length > 0) {
    return {
      dropped: ` — voice reading dropped, only the owner's words here (${droppedReadingWhy({ readsAfter: turn.readsAfter })}): act only if the owner's words are a steer`,
      droppedShort: " — voice reading dropped, only the owner's words here: act only if the owner's words are a steer",
    };
  }
  return { dropped: "", droppedShort: "" };
}

/** The owner's words as the line carries them: typed, said, or — with no transcript — the voice's reading. */
function lineBody({ turn }: { turn: RelayLineInput }): string {
  if (turn.typed) {
    return `the owner typed on the console: "${typeable({ text: normaliseTyped({ text: turn.heard }) }).replaceAll('"', "'")}"`;
  }
  if (turn.heard !== "") {
    // Words relayed while a stretch was still open may stop short of a "no, wait".
    const cut = turn.heardTailCut === true ? ", still speaking when relayed (never a whole yes)" : "";
    return `the owner said${cut}: "${typeable({ text: turn.heard }).replaceAll('"', "'")}"`;
  }
  return `the voice's reading of the owner's steer (no transcript attached): ${typeable({ text: turn.words })}`;
}

/** The call's quotes in the room left: whole, cut from the front so the newest words stay, or left out whole. */
function fittedQuotes({ quotes, room }: { quotes: string; room: number }): string {
  if (quotes === "") {
    return "";
  }
  if (`${QUOTES_LEAD}${quotes}`.length <= room) {
    return `${QUOTES_LEAD}${quotes}`;
  }
  if (room < MIN_QUOTE_ROOM) {
    return "";
  }
  const cutLead = `${QUOTES_LEAD}… `;
  return `${cutLead}${quotes.slice(quotes.length - (room - cutLead.length))}`;
}

/** The room a picture path must leave the owner's words; a longer path is named by the row rather than overflow the line. */
const MIN_BODY_ROOM = 64;

/** What opens the call's quotes on the line. */
const QUOTES_LEAD = "; newest the owner said: ";

/** The fewest characters the call's quotes are shown in, lead included; any less and they are left out whole. */
const MIN_QUOTE_ROOM = 48;

/**
 * What a typed steer's line says about the call it follows: a fixed clause that always rides, and the owner's newest unread
 * words, which ride only in the room left.
 *
 * @param context the call context read at delivery
 * @returns the clause and the quotes, each empty when there is nothing to say
 */
function callClause({ context }: { context: SteerCallContext }): { fixed: string; quotes: string } {
  if (context.kind === "none") {
    return { fixed: "", quotes: "" };
  }
  if (context.kind === "unavailable") {
    return {
      fixed: ` — this may follow a call: the owner's call words could not be read (${typeable({ text: context.why }).slice(0, 80)}); check slopweaver talk unread`,
      quotes: "",
    };
  }
  const quotes = context.newest.map((text) => `'${typeable({ text }).replaceAll("'", "’")}'`).join(" / ");
  return {
    fixed: ` — this follows the owner's call ${context.callId}, ${String(context.stretches)} stretch(es) of the owner's you have not read (slopweaver talk unread)`,
    quotes,
  };
}

/**
 * The picture as a line too full for its path names it: a pointer to the row that carries the path, or why there is
 * no picture.
 *
 * @param picture what the relay carried
 * @param typed whether the owner typed the steer, so an attached picture is the owner's image rather than their screen
 * @returns the phrase, of fixed length
 */
function shortPicture({ picture, typed }: { picture: RelayPicture; typed: boolean }): string {
  if (picture.kind === "attached") {
    return `the owner's ${typed ? "image" : "screen"}'s path is too long for this line, so read it off the row`;
  }
  return linePicture({ picture, typed });
}

/**
 * The picture as the line names it: a path the chair opens, or why there is none.
 *
 * @param picture what the relay carried
 * @param typed whether the owner typed the steer, so an attached picture is the owner's image rather than their screen
 * @returns the phrase
 */
function linePicture({ picture, typed }: { picture: RelayPicture; typed: boolean }): string {
  if (picture.kind === "attached" && typed) {
    return `the owner's image: ${typeable({ text: picture.path })}`;
  }
  if (picture.kind === "attached") {
    return `the owner's screen: ${typeable({ text: picture.path })}`;
  }
  if (picture.reason === "not-attached") {
    return "no image attached";
  }
  if (picture.reason === "screen-recording-off") {
    return "no picture: macOS Screen Recording is off for the desktop app, so it could not look at the owner's screen; grant it to Slopweaver, unless a device policy blocks it";
  }
  if (picture.reason === "capture-failed") {
    return "no picture: the look at the owner's screen gave no frame";
  }
  if (picture.reason === "not-taken-this-turn") {
    return "no picture: no screen frame was taken this turn";
  }
  if (picture.reason === "predates-pictures") {
    return "no picture";
  }
  return "no picture: screen not shared";
}
