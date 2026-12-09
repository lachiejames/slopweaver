/**
 * What `talk land` reads off the call file before it lands anything: which utterance an anchor names, and whether the
 * words a session passed are whole-word runs of what they said.
 */
import { callTouchedByTestInstance } from "../../../talk/callOrigin.js";
import { readCallEntries } from "../../../talk/callStore.js";
import { carries } from "../../../talk/cardLanding.js";
import { closedCardUtterances } from "../../../talk/cardUtterance.js";

/** A call segment anchor: the call id, then the segment. */
const CALL_ANCHOR = /^call:([^#]+)#/u;

/** What the call file holds for a call anchor's utterance. */
export interface CallSaid {
  readonly words: string;
  readonly decidedIso: string;
  /** A stretch of it the call never finished, or one it capped (`../../../talk/cardUtterance.ts`). */
  readonly wordsCut: boolean;
}

/**
 * What the call file knows of the utterance a call anchor names: the anchors its later segments carry and the relays
 * that carried it. A session landing a second card then finds the row a transcript landing already wrote under a
 * later segment, rather than registering a second one for the same words. A call anchor naming no
 * utterance on file is PENDING, never an empty list: its segment has not reached the file yet — a keepalive can land a
 * later one first — and landing it blind would register a row beside the one that later segment's landing wrote.
 * The anchor may be any of the utterance's segments, since a landing made before its first segment
 * arrived carries a later one.
 *
 * @param anchor the anchor `talk land` was given, a call segment or anything else
 * @param home the Slopweaver home
 * @returns the other anchors, the relays and what they said, empty for an anchor that is not a call's, or why a call's is
 * not on file, or why it is refused as a test-instance call
 */
export function utteranceOnFile({ anchor, home }: { anchor: string; home: string }):
  | {
      readonly kind: "found";
      readonly laterAnchors: readonly string[];
      readonly relayTurns: readonly string[];
      /**
       * What they said, when they began and whether the call cut the words short, for a call anchor: the call file, not the
       * session, is their authority.
       */
      readonly said: CallSaid | undefined;
    }
  | { readonly kind: "pending"; readonly why: string }
  | { readonly kind: "refused"; readonly why: string } {
  const callId = CALL_ANCHOR.exec(anchor)?.[1];
  if (callId === undefined) {
    return { kind: "found", laterAnchors: [], relayTurns: [], said: undefined };
  }
  const entries = readCallEntries({ callId, home });
  if (entries.isErr()) {
    return { kind: "pending", why: `call ${callId} could not be read: ${entries.error.message}` };
  }
  // A test-instance call is never their words, so no card lands from it, by hand or from a transcript.
  if (callTouchedByTestInstance({ entries: entries.value })) {
    return { kind: "refused", why: `call ${callId} was placed by the desktop test instance — its words are not their` };
  }
  const found = closedCardUtterances({ callId, ended: true, entries: entries.value }).find(
    (utterance) => utterance.anchor === anchor || utterance.laterAnchors.includes(anchor),
  );
  if (found === undefined) {
    return {
      kind: "pending",
      why: `call ${callId} holds no utterance with ${anchor} yet — run this again once it does`,
    };
  }
  const anchors = [found.anchor, ...found.laterAnchors].filter((one) => one !== anchor);
  const said = { decidedIso: found.decidedIso, words: found.words, wordsCut: found.wordsCut };
  return { kind: "found", laterAnchors: anchors, relayTurns: found.relayTurns, said };
}

/**
 * The words and instant a session's landing writes. For a call anchor they are what the call file holds — the whole
 * utterance and when they began it — and words that are not a whole-word run of it are refused: a ruling or a dispatch
 * row carries what they said, never what a session wrote under their anchor. Any other anchor is the
 * session's own, and so are its words.
 *
 * @param said what the call file holds for the anchor, when it is a call's
 * @returns the words and instant to land, with whether the call cut them (unknown for a session's own anchor), or why
 *   the session's words are not theirs
 */
export function landedSaying({
  decidedIso,
  said,
  words,
}: {
  decidedIso: string;
  said: CallSaid | undefined;
  words: string;
}):
  | {
      readonly kind: "land";
      readonly words: string;
      readonly decidedIso: string;
      readonly wordsCut: boolean | undefined;
    }
  | { readonly kind: "refused"; readonly why: string } {
  if (said === undefined) {
    return { decidedIso, kind: "land", words, wordsCut: undefined };
  }
  if (!carries({ landed: said.words, words })) {
    return {
      kind: "refused",
      why: `they said "${said.words}" there, which does not hold "${words}" — pass the words they said`,
    };
  }
  return { decidedIso: said.decidedIso, kind: "land", words: said.words, wordsCut: said.wordsCut };
}
