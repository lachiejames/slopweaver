/**
 * Whether one typed message may take one look at the owner's screen. A typed ask to
 * look is first class, screen reading is not constant between questions, only on an explicit ask.
 *
 * The authority is the owner's words, never the model's choice to call a tool: a message that did not ask gets no frame however
 * the turn goes. It is spent before the capture starts, so two `read_screen` calls in one turn take one frame between
 * them. A question ABOUT seeing ("are you looking at my screen?") is not an ask, and is answered in words.
 *
 * The owner's words are read sentence by sentence, and only the message's first and last sentences can ask: the owner
 * writes an instruction around what they paste, while one quoted inside a paste sits between. A negation or a question
 * about seeing vetoes only the sentence it is in, so a "not" in pasted text never refuses the ask typed after it.
 *
 * Pure. The state's owner is `useTypedTalk.ts`, and the capture's own check is `lookRefusal` in the desktop shell.
 */
import { MESSENGER_ATTACHMENT_LINE } from "./messengerAttachment";

/** The one typed message that may take a look, while it may. */
export interface TypedLookState {
  /** The message the authority belongs to. */
  readonly messageId: string;
  /** The owner's words in it. */
  readonly text: string;
  /** `sending` until the thread announces a turn, so a late tool call of the turn before takes no frame. */
  readonly phase: "sending" | "replying";
  /** Whether its one look has been taken. */
  readonly spent: boolean;
}

/** What the gate rules on one tool call. */
export type TypedLookDecision =
  { readonly kind: "allow"; readonly messageId: string } | { readonly kind: "refuse"; readonly reason: string };

/** Questions about whether the voice can or does see, which look like asks and are not. */
const SIGHT_QUESTIONS: readonly RegExp[] = [
  /\bare you (?:\w+ )?(?:looking|seeing|reading|watching|viewing|checking)\b/,
  /\b(?:can|could) you (?:\w+ )?see\b/,
  /\bdo you (?:\w+ )?(?:see|have access)\b/,
  /\bhave you (?:\w+ )?(?:seen|looked)\b/,
  /\bdid you (?:\w+ )?(?:see|look)\b/,
  /\bhow do you (?:\w+ )?(?:see|look)\b/,
  /\bwhat can you see\b/,
];

/*
 * A typed ask is held to more than a spoken one. A call's look-ask list (`lookAck.ts`) only picks the voice's
 * acknowledgement, so "I deleted this screenshot" matching it costs a line; here a match lets a frame be taken. So the
 * ask must OPEN a clause, after nothing but softeners: "can you look at my screen" asks, "I'll look at this later",
 * "don't look at my screen" and "I deleted this screenshot" do not. A sentence starts a clause, and so does a comma,
 * semicolon or colon inside one. A blank line ends a sentence as a full stop does, so an ask opening a new paragraph
 * asks; a single line break is a wrap and does not.
 */

/** Any run of the softeners that may stand before an ask without making it something else. */
const SOFTENERS =
  "(?:(?:please|pls|can you|could you|would you|will you|just|now|ok|okay|then|so|hey|quickly|go ahead and)\\s+)*";

/** What may stand before an ask in its clause: the sentence's start or a clause mark, then any run of softeners. */
const CLAUSE_OPENER = `(?:^|[,;:]\\s*)${SOFTENERS}`;

/*
 * A paste the composer could not hold whole ends on the owner's note that it was cut, and the ask rides that note's
 * connective: "(truncated because over 16k chars so read my screen to see the rest". The connective opens an ask only
 * after a sentence that OPENS on the cut, never in general: "the workers retry and check the screen" and "it said so
 * read my screen" describe, and a generic `so`/`and` opener could not tell those from an imperative. Between the cut and
 * the connective stands nothing but a comma, or for `so` the cut's own `because …` reason, so a subject the note names
 * ("Cut off, the reviewer checked the output and read my screen") never lends its verb to the ask. The note opens its
 * sentence or clause, or a bracket mid-line, where a paste cut inside a sentence leaves it ("1980 MHz (truncated …");
 * a bare word mid-sentence never opens it, so "the importer was cut off and read the screen buffer" describes.
 */
const TRUNCATED_PASTE_OPENER = `(?:^[(\\[]?|[,;:]\\s*[(\\[]?|\\s[(\\[])\\s*(?:it )?(?:was |got |is )?(?:truncated|cut off)(?:,?\\s*(?:so|and)| because [^.!?,]*? so)\\s+${SOFTENERS}`;

/** What the screen asks name, as a thing in front of the owner now. */
const SCREEN_OBJECT = "(?:my|the|this|that|your) screen\\b(?! ?reader)";

/** A put-off that turns an imperative into a plan: "read my screen later" asks for nothing now. */
const NOT_NOW = "(?! (?:later|tomorrow|sometime|eventually)\\b)";

/** The asks themselves, each an imperative. */
const TYPED_ASK_VERBS: readonly string[] = [
  `look at (?:(?:my|the|this|that|your) (?:image|picture|screenshot|screen ?shot|page|card|window)\\b|${SCREEN_OBJECT})${NOT_NOW}`,
  `(?:read|check) ${SCREEN_OBJECT}${NOT_NOW}`,
  // The rest of what the owner pasted, read off the screen it is still on.
  `read (?:the )?rest (?:off|from|of) ${SCREEN_OBJECT}`,
  // Bare only: "look at this code: …" names what the owner pasted, not their screen.
  "look at (?:this|that|it)(?: (?:please|pls|now|for me))?\\s*(?:$|[.!?,;])",
  "(?:take|have) (?:a (?:quick |closer |proper )?|another )look(?: at (?:this|that|these|it|my screen|the screen)\\b)?(?! (?:at|into|through|over|for|around|later|of)\\b)",
  "(?:take|grab|get) (?:a |another |a new |one more )?screenshot",
  "screenshot (?:this|that|it|my screen)\\b",
  "look here\\b",
  // Pointing at what is on screen names it as surely as "look" does; "open this card's link" points past it.
  "(?:open|read|start) (?:this|that) (?:card|page)\\b(?!'s\\b)",
  "(?:bring|pull) up (?:my|the) screen\\b",
  "what am i looking at\\b",
  // Pointing at what is on screen: "see that on my screen now". "can you see that on my screen?" is a sight question.
  `see (?:this|that|it|what'?s) on ${SCREEN_OBJECT}${NOT_NOW}`,
];

/** One typed look ask: an imperative opening its clause, or riding a cut paste's own note. */
const TYPED_LOOK_ASK = new RegExp(`(?:${CLAUSE_OPENER}|${TRUNCATED_PASTE_OPENER})(?:${TYPED_ASK_VERBS.join("|")})`);

/**
 * A negation anywhere in the ask's own sentence vetoes it, before the verb or after: "Don't, please, look at my screen"
 * opens a clause with the ask and still refuses it, as "look at my screen, actually don't" does. A negation in another
 * sentence, pasted or typed, is about something else.
 */
const NEGATION =
  /\b(?:don'?t|dont|do not|never|not|no need|nope|stop|without|won'?t|shouldn'?t|can'?t|cannot|couldn'?t|needn'?t|mustn'?t|wouldn'?t|hold off|nevermind|scratch that|cancel that|forget (?:it|that))\b/;

/**
 * A sentence that takes a look back without asking for one: a negation and then a look's own words ("Actually, don't
 * look at my screen"), or a bare retraction ("Actually, don't.", "Never mind"). It vetoes as its own sentence's ask would.
 */
const RETRACTIONS: readonly RegExp[] = [
  new RegExp(`${NEGATION.source}.*\\b(?:look|looking|read|check|screenshot|screen)\\b`),
  /^(?:(?:actually|no|wait|oh|ok|okay),? )*(?:don'?t|dont|do not|never ?mind|nevermind|nope|no|stop|hold off|cancel that|scratch that)[.!]*$/,
];

/** What the model is told when a typed turn's look is refused. */
const NOT_ASKED =
  "No look was taken: the owner did not ask for one in this message. Ask what the owner is looking at, or for its link.";

/**
 * The detail a typed turn's not-asked refusal carries on the voice's failure record (`screenLooks.ts`). The toast
 * classifier (`voiceFailureToast.ts`) keeps exactly this one quiet: the gate working as designed is not a failure the
 * owner should see, while every other refused look still toasts.
 */
export const TYPED_LOOK_NOT_ASKED_DETAIL = "not asked for in this message";

/** A blank line, which ends a sentence as a full stop does. */
const BLANK_LINE = /\r?\n[ \t]*\r?\n/;

/** The space after a sentence's stops and any closing quote or bracket; a stop inside a token ("a.b") ends nothing. */
const AFTER_STOP = /(?<=[.!?]["')\]]*)\s+/;

/**
 * The owner's own words in sentences, lowered, each with its wraps folded to one space. The composer's `[Attached: …]`
 * lines are not the owner's words, so they neither ask nor push the owner's last sentence off the edge.
 *
 * @param text the owner's message as sent
 * @returns its non-empty sentences, in order
 */
function sentencesOf({ text }: { text: string }): readonly string[] {
  return text
    .replace(MESSENGER_ATTACHMENT_LINE, "\n\n")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .split(BLANK_LINE)
    .flatMap((paragraph) => paragraph.replace(/\s+/g, " ").trim().split(AFTER_STOP))
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
}

/**
 * What one sentence says about a look.
 *
 * @param sentence one sentence, lowered
 * @returns `false` when it vetoes (its ask negated or a question about seeing, or a look taken back with no ask), `true`
 *   for an ask nothing in it vetoes, and `undefined` when it says nothing about a look
 */
function sentenceDecision({ sentence }: { sentence: string }): boolean | undefined {
  if (!TYPED_LOOK_ASK.test(sentence)) {
    if (RETRACTIONS.some((retraction) => retraction.test(sentence))) {
      return false;
    }
    return undefined;
  }
  return !NEGATION.test(sentence) && !SIGHT_QUESTIONS.some((question) => question.test(sentence));
}

/**
 * Whether one typed message asks for a look at the owner's screen. Its last sentence decides when it asks, vetoes or
 * takes a look back, so a closing correction wins; else its first, so an ask before a question still asks, unless any
 * later sentence takes it back. A sentence between them never asks, being where a paste's own words sit.
 *
 * @param text the owner's message
 * @returns true for an explicit ask, false for anything else, a question about seeing included
 */
export function isTypedLookAsk({ text }: { text: string }): boolean {
  const sentences = sentencesOf({ text });
  const last = sentences.at(-1);
  if (last === undefined) {
    return false;
  }
  const fromLast = sentenceDecision({ sentence: last });
  if (fromLast !== undefined) {
    return fromLast;
  }
  // Non-empty, the last having been found.
  if (sentenceDecision({ sentence: sentences[0] }) !== true) {
    return false;
  }
  // An ask that opens the message yields to a take-back anywhere after it, a paste's own included: that refusal fails
  // safe, and the owner asks again.
  return !sentences.slice(1).some((sentence) => RETRACTIONS.some((retraction) => retraction.test(sentence)));
}

/**
 * The provider's hold on the one typed look, read and replaced through functions: a hook handed the ref itself would be
 * mutating its own argument, which React's compiler refuses.
 */
export interface TypedLookCell {
  /** The authority held now. */
  readonly get: () => TypedLookState | undefined;
  /** Replaces it. */
  readonly set: (next: TypedLookState | undefined) => void;
}

/**
 * The authority one sent message carries. None beside an earlier send of unknown fate: that send may still start a
 * turn, and a turn's notice does not say which message started it, so the turn heard next could be the earlier one's
 * and its `read_screen` would spend this message's look.
 *
 * @param text the owner's words in it
 * @param setAside whether an earlier send of unknown fate is still owed a turn
 * @returns its unspent authority, or `undefined` when it did not ask or could not be told apart
 */
export function typedLookOnSend({
  messageId,
  text,
  setAside,
}: {
  messageId: string;
  text: string;
  setAside: boolean;
}): TypedLookState | undefined {
  if (setAside || !isTypedLookAsk({ text })) {
    return undefined;
  }
  return { messageId, phase: "sending", spent: false, text };
}

/**
 * Rule on one tool call of a typed turn. The caller marks the authority spent synchronously on `allow`, before anything
 * awaits.
 *
 * @param state the authority held
 * @param tool the tool being called
 * @returns `allow` for this turn's one `read_screen`, else `refuse` with what the model is told
 */
export function typedLookGate({ state, tool }: { state: TypedLookState | undefined; tool: string }): TypedLookDecision {
  if (tool !== "read_screen" || state === undefined || state.spent || state.phase !== "replying") {
    return { kind: "refuse", reason: NOT_ASKED };
  }
  return { kind: "allow", messageId: state.messageId };
}
