/**
 * What the transcript sink has heard of the current call, for `./transcriptSink.ts`: the stretch of speech still open,
 * the card each stretch BEGAN over, and the cards the owner's utterances since the last relay began over. It builds the
 * segment lines; the sink alone decides when one is queued and posted, and a line counts as carried only once the sink
 * says it queued it (`wrote`). Speech heard before the call's open line went in is refused by the sink, so it stays
 * here until the open line lets it through. A line carries at most the verb's bound of a stretch (`segmentText`), so
 * a stretch is carried once its line carries all of it a line can, and `wrote` says the first queued line that cut it.
 *
 * Every word the owner says while a card is open lands on that card. The card is taken the
 * first time a segment id is heard and kept for every later line of it, so opening the next card while finishing a
 * sentence does not move the sentence.
 */

import { type HeardOver, heardOverAfter } from "./heardOver";
import type { OpenCardContext } from "./pageVoice";
import { type CallLine, segmentLine, segmentText, TRANSCRIPT_TEXT_MAX } from "./talkTranscript";
import type { HeardStamp, OpenSpeech } from "./transcriptSinkContract";

/** A stretch heard with no card open. */
const NO_CARD: OpenCardContext = { open: undefined, openBy: undefined };

/** A stretch of speech still open, and the call it is of. */
type HeldSpeech = OpenSpeech & { readonly call: string };

/** One line of a named call, for the sink to queue, and the speech it was built of as heard. */
export interface CallSegment {
  readonly call: string;
  readonly line: CallLine;
  /**
   * The stretch's id, its text as the line carries it (`segmentText`) — what `wrote` records as carried, since words
   * past the verb's bound can never reach the file — and whether that bound cut words of it.
   */
  readonly heard: { readonly id: string; readonly text: string; readonly cut: boolean };
}

/** One sink's hearing of the current call. A new call starts it all again. */
export class TranscriptHearing {
  private readonly nowIso: () => string;
  private speech: HeldSpeech | undefined;
  // The open stretch as the last partial the sink QUEUED carried it.
  private written: { readonly cut: boolean; readonly id: string; readonly text: string } | undefined;
  // The card open when each segment id was first heard, and whether the voice opened it, for this call only.
  private openedOn = new Map<string, HeardStamp>();
  // When each segment id of this call was first offered to the sink, until a line of it is queued.
  private offeredAt = new Map<string, string>();
  // The segment ids of this call with a line queued.
  private queued = new Set<string>();
  // The finals of this call the sink refused before its open line went in.
  private kept: CallSegment[] = [];
  // The segment ids of this call whose queued line the verb's bound cut, each said once.
  private cut = new Set<string>();
  private heard: HeardOver | undefined;

  /**
   * A hearing with nothing heard.
   *
   * @param nowIso the clock each segment line is stamped with
   */
  constructor({ nowIso }: { nowIso: () => string }) {
    this.nowIso = nowIso;
  }

  /** A new call: no speech open, no stretch stamped, nothing the owner said since a relay. */
  beginCall(): void {
    this.speech = undefined;
    this.written = undefined;
    this.openedOn = new Map();
    this.offeredAt = new Map();
    this.queued = new Set();
    this.kept = [];
    this.cut = new Set();
    this.heard = undefined;
  }

  /**
   * The cards the owner's utterances since the last relay began over.
   *
   * @returns those cards, or `undefined` when the owner has said nothing since
   */
  heardOver(): HeardOver | undefined {
    return this.heard;
  }

  /**
   * What one segment of this call was stamped with when first heard.
   *
   * @returns the card it began over, or `undefined` for a segment this call has not heard
   */
  heardStamp({ segmentId }: { segmentId: string }): HeardStamp | undefined {
    return this.openedOn.get(segmentId);
  }

  /** A relay went out carrying the owner's words so far: what a later one is about starts again from their next words. */
  relayed(): void {
    this.heard = undefined;
  }

  /**
   * A stretch of the current call the grouper updated, now held open. A stretch is offered the moment it is first
   * heard, so its first line is when the owner began: a relay posted before the next snapshot already carries these words,
   * and must not read as having come before them.
   *
   * @returns its partial line when this is the first time it was heard, else `undefined`
   */
  speaking({
    call,
    current,
    speech,
    stamp,
  }: {
    call: string;
    current: string | undefined;
    speech: OpenSpeech;
    stamp: HeardStamp;
  }): CallSegment | undefined {
    const first = !this.openedOn.has(speech.id);
    this.hear({ call, current, speech, stamp });
    this.speech = { ...speech, call };
    if (!first) {
      return undefined;
    }
    return this.openPartial();
  }

  /**
   * A stretch the grouper closed. Only this call's own close ends the speech held open: ids repeat across calls.
   *
   * @returns its final line, over the card it began over
   */
  spoke({
    call,
    current,
    speech,
    stamp,
  }: {
    call: string;
    current: string | undefined;
    speech: OpenSpeech;
    stamp: HeardStamp;
  }): CallSegment {
    if (this.speech?.id === speech.id && this.speech.call === call) {
      this.speech = undefined;
    }
    const began = this.hear({ call, current, speech, stamp });
    return this.segmentOf({ began, call, final: true, ofThisCall: call === current, speech });
  }

  /**
   * The speech still open, as a partial. It is not counted as carried until the sink says it queued it (`wrote`).
   *
   * @returns its call and partial line, or `undefined` while no speech is open
   */
  openPartial(): CallSegment | undefined {
    const open = this.speech;
    if (open === undefined) {
      return undefined;
    }
    const began = this.openedOn.get(open.id);
    return this.segmentOf({
      began: { open: began?.open, openBy: began?.openBy },
      call: open.call,
      final: false,
      ofThisCall: true,
      speech: open,
    });
  }

  /**
   * The speech still open, as a partial, when it changed since the last one queued.
   *
   * @returns its call and partial line, or `undefined` when none is open or it is unchanged
   */
  changedPartial(): CallSegment | undefined {
    if (this.speech === undefined || this.carried({ speech: this.speech })) {
      return undefined;
    }
    return this.openPartial();
  }

  /**
   * The sink queued this line: its stretch's words are carried as far as the line can carry them, and a final kept
   * for the open line is done with.
   *
   * @param segment a line this hearing built, as the sink queued it
   * @returns true the first time on this call that a queued line of its stretch lost words to the verb's bound
   */
  wrote({ segment }: { segment: CallSegment }): boolean {
    this.queued.add(segment.heard.id);
    this.offeredAt.delete(segment.heard.id);
    this.kept = this.kept.filter((kept) => kept !== segment);
    if (segment.line.kind === "segment" && !segment.line.final) {
      this.written = { cut: segment.heard.cut, id: segment.heard.id, text: segment.heard.text };
    }
    if (!segment.heard.cut || this.cut.has(segment.heard.id)) {
      return false;
    }
    this.cut.add(segment.heard.id);
    return true;
  }

  /**
   * The sink refused this call's final because the call's open line has not gone in yet: it is kept until it does,
   * carrying when its stretch was first offered, since it will be stamped after the open line.
   *
   * @param segment a final this hearing built for the current call
   */
  keep({ segment }: { segment: CallSegment }): void {
    const first = this.offeredAt.get(segment.heard.id);
    if (segment.line.kind !== "segment" || segment.line.beganIso !== undefined || first === undefined) {
      this.kept.push(segment);
      return;
    }
    this.kept.push({ ...segment, line: { ...segment.line, beganIso: first } });
  }

  /**
   * The finals of this call kept until its open line went in, in the order they closed.
   *
   * @returns them, each to be offered to the sink again
   */
  keptFinals(): readonly CallSegment[] {
    return [...this.kept];
  }

  /**
   * Whether `call` holds words a line could still carry and none queued has — the open stretch since the last partial
   * queued, or a final kept for the open line. Words past the verb's bound are never among them: no line can carry
   * them, so the sink says them cut once instead (`wrote`).
   *
   * @param call the call asked about; speech held for another call answers false
   * @returns true while that call has words only in memory
   */
  changedFor({ call }: { call: string }): boolean {
    const open = this.speech;
    const openChanged = open?.call === call && !this.carried({ speech: open });
    return openChanged || this.kept.some((kept) => kept.call === call);
  }

  /** The speech held for the call, and every final kept for its open line, is done with: the call ended. */
  clearSpeech(): void {
    this.speech = undefined;
    this.kept = [];
  }

  // Whether the last partial queued already carries this speech as far as a line can: words past the verb's bound
  // change nothing a line would carry, so they queue no copy of the same line — once a queued line has been said
  // cut. A stretch queued whole at the bound that then grows past it queues that same line once more, so the cut
  // is said.
  private carried({ speech }: { speech: OpenSpeech }): boolean {
    const written = this.written;
    if (written?.id !== speech.id || written.text !== segmentText({ text: speech.text })) {
      return false;
    }
    return written.cut || speech.text.length <= TRANSCRIPT_TEXT_MAX;
  }

  // One line of a stretch. A stretch of this call offered before but never queued — refused before the open line
  // went in — carries when it was first offered, so the stamp the sink gives it after the open line does not move
  // when the stretch began.
  private segmentOf({
    began,
    call,
    final,
    ofThisCall,
    speech,
  }: {
    began: OpenCardContext;
    call: string;
    final: boolean;
    ofThisCall: boolean;
    speech: OpenSpeech;
  }): CallSegment {
    const atIso = this.nowIso();
    const heard = {
      cut: speech.text.length > TRANSCRIPT_TEXT_MAX,
      id: speech.id,
      text: segmentText({ text: speech.text }),
    };
    const line = segmentLine({
      atIso,
      final,
      id: speech.id,
      open: began.open,
      openBy: began.openBy,
      text: speech.text,
      who: speech.who,
    });
    if (!ofThisCall || line.kind !== "segment" || this.queued.has(speech.id)) {
      return { call, heard, line };
    }
    const first = this.offeredAt.get(speech.id);
    if (first === undefined) {
      this.offeredAt.set(speech.id, atIso);
      return { call, heard, line };
    }
    return { call, heard, line: { ...line, beganIso: first } };
  }

  // Stamp a segment of the current call with the card it began over, and keep the owner's latest one for a relay.
  private hear({
    call,
    current,
    speech,
    stamp,
  }: {
    call: string;
    current: string | undefined;
    speech: OpenSpeech;
    stamp: HeardStamp;
  }): HeardStamp {
    // A late event of an earlier call is never recorded, and must not claim a segment id in this call's map: ids
    // repeat across calls, so its card would become this call's for that id.
    if (call !== current) {
      return NO_CARD;
    }
    const began = this.openOf({ id: speech.id, now: stamp });
    // A relay is about the card the owner's words began over whoever opened it: a steer on a card the voice opened is the owner's.
    this.heard = heardOverAfter({
      context: began.context,
      held: this.heard,
      open: began.open,
      segmentId: speech.id,
      who: speech.who,
    });
    return began;
  }

  private openOf({ id, now }: { id: string; now: HeardStamp }): HeardStamp {
    const held = this.openedOn.get(id);
    if (held !== undefined) {
      return held;
    }
    this.openedOn.set(id, now);
    return now;
  }
}
