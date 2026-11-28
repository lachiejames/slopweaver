/**
 * What waits behind a call's close on its way to disk, for `./transcriptSink.ts`. A reconnect step, or a tool's answer
 * that arrived after its call closed, reaches the queue only once that call's `closed` line was WRITTEN — the route
 * answered 200 for it — so no post, a keepalive racing the close included, lands one ahead of the close or without it.
 * Until then a call's lines wait here; a close the queue dropped or the route refused takes them with it.
 */

import type { QueuedLine } from "./talkTranscript";

/** What one written close lets through: the tool answers, whose loss is said, and the steps, which drop themselves. */
export interface ReleasedBehindClose {
  readonly answers: readonly QueuedLine[];
  readonly steps: readonly QueuedLine[];
}

const closesIn = ({ lines }: { lines: readonly QueuedLine[] }): string[] =>
  lines.filter((queued) => queued.line.kind === "closed").map((queued) => queued.callId);

const isStep = (queued: QueuedLine): boolean => queued.line.kind === "reconnect";

/** One sink's closes: which were written, and what waits behind each one not yet written. */
export class TranscriptCloses {
  private readonly written = new Set<string>();
  private readonly waiting = new Map<string, QueuedLine[]>();

  /** The call's close was queued: what reaches the call from now waits behind it. */
  closing({ call }: { call: string }): void {
    this.waiting.set(call, []);
  }

  /**
   * The lines waiting behind the call's close; a line pushed onto them waits with them.
   *
   * @returns them, or `undefined` when no close of that call is waiting to be written
   */
  waitingBehind({ call }: { call: string }): QueuedLine[] | undefined {
    return this.waiting.get(call);
  }

  /**
   * Whether the call's close was written.
   *
   * @returns true once the route took a batch holding it
   */
  wroteClose({ call }: { call: string }): boolean {
    return this.written.has(call);
  }

  /**
   * The closes in a batch the route took: each is written now, and what waited behind it goes through.
   *
   * @returns what each close let through, in the order the closes were queued
   */
  took({ lines }: { lines: readonly QueuedLine[] }): ReleasedBehindClose[] {
    const released: ReleasedBehindClose[] = [];
    for (const call of closesIn({ lines })) {
      this.written.add(call);
      const held = this.waiting.get(call);
      this.waiting.delete(call);
      if (held !== undefined) {
        released.push({ answers: held.filter((queued) => !isStep(queued)), steps: held.filter(isStep) });
      }
    }
    return released;
  }

  /**
   * The closes in lines that were lost take what waited behind them. A step goes quietly; a tool's answer is evidence.
   *
   * @returns the tool answers that went with those closes, for the sink to say
   */
  lost({ lines }: { lines: readonly QueuedLine[] }): QueuedLine[] {
    const answers: QueuedLine[] = [];
    for (const call of closesIn({ lines })) {
      const held = this.waiting.get(call);
      this.waiting.delete(call);
      if (held !== undefined) {
        answers.push(...held.filter((queued) => !isStep(queued)));
      }
    }
    return answers;
  }
}
