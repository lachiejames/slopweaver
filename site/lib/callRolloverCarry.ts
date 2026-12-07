/**
 * The page's half of carrying a running Codex turn across a context rollover: asking the server once
 * (`/api/talk/call/[id]/carry`), holding the floor while it answers, and remembering whether it carried the turn or
 * refused. {@link QuietRollover} (`./callRollover.ts`) asks this what holds the floor; the server half is
 * `./talkPlanCarry.ts`, and why the carry exists is said there.
 */

/** What holds the floor while the server is asked to carry the one running Codex turn to the successor. */
export const CARRYING_HOLD = "the running turn is being carried to the successor";

/** Where the page's ask to carry a turn stands: still asking, carried by the server, or refused by it. */
type CarryState = "asking" | "carried" | "refused";

/** The two seams a carry uses, both `RolloverSeams` members. */
export interface CarrySeams {
  /**
   * Ask the server to carry a running Codex turn of `callId` to the successor: settles with `refused` naming why it
   * would not, or `undefined` once it did.
   */
  readonly carry: (input: { readonly callId: string; readonly turnId: string }) => Promise<{
    readonly refused: string | undefined;
  }>;
  /** Write one line onto the call the ask arrived on. */
  readonly journal: (input: { readonly detail: string }) => void;
}

/** One page's carry for its held ask: at most one turn of one call, asked about once. */
export class RolloverCarry {
  private carrying: { readonly callId: string; readonly turnId: string; state: CarryState } | undefined = undefined;
  private readonly seams: CarrySeams;

  constructor({ seams }: { seams: CarrySeams }) {
    this.seams = seams;
  }

  /**
   * What holds the floor once a carriable turn is counted: the page's own verdict, unless that verdict is only the
   * turn the server has carried. While the server is still answering, the floor is held whatever the page now sees —
   * the turn the server interrupts ends on its own, and a release before the answer could open the successor before
   * the server decided. A turn not yet asked about is asked about now.
   *
   * @param callId the call the held ask is on
   * @param carryTurnId the turn the page judged carriable this sample, if any
   * @param hold the page's own verdict
   * @returns what holds the floor
   */
  hold({
    callId,
    carryTurnId,
    hold,
  }: {
    callId: string | undefined;
    carryTurnId: string | undefined;
    hold: string | undefined;
  }): string | undefined {
    if (callId === undefined) {
      return hold;
    }
    const carrying = this.carrying?.callId === callId ? this.carrying : undefined;
    if (carrying?.state === "asking") {
      return CARRYING_HOLD;
    }
    const sameTurn = carrying !== undefined && carrying.turnId === carryTurnId;
    // Carried, its turn holds nothing; any other work holds as before, and is never carried in its place, since a
    // second carry would replace the first in the server's one slot.
    if (carrying?.state === "carried") {
      return sameTurn ? undefined : hold;
    }
    if (carryTurnId === undefined || sameTurn) {
      return hold;
    }
    this.carrying = { callId, state: "asking", turnId: carryTurnId };
    void this.ask({ callId, turnId: carryTurnId });
    return CARRYING_HOLD;
  }

  /**
   * Ask the server once and record its answer. A request that threw is a refusal, so the floor never stays held on a
   * carry nobody will answer.
   *
   * @param callId the call the turn runs on
   * @param turnId the turn to carry
   */
  private async ask({ callId, turnId }: { callId: string; turnId: string }): Promise<void> {
    let refused: string | undefined;
    try {
      ({ refused } = await this.seams.carry({ callId, turnId }));
    } catch (cause) {
      refused = `the carry request failed: ${String(cause)}`;
    }
    this.answered({ callId, refused, turnId });
  }

  /**
   * The turn the server carried for `callId`, read as the ask goes ahead: carried, the interrupted turn ends and frees
   * the floor on its own, so whether it was carried is read here rather than off the floor's verdict.
   *
   * @param callId the call the held ask is on
   * @returns the carried turn's id, or `undefined` when none was carried for that call
   */
  carriedTurn({ callId }: { callId: string | undefined }): string | undefined {
    const carrying = this.carrying;
    if (carrying === undefined || carrying.callId !== callId || carrying.state !== "carried") {
      return undefined;
    }
    return carrying.turnId;
  }

  /**
   * Forget the carry: the ask went ahead, or the call it was asked on ended or was replaced.
   *
   * @param keepCallId a call whose carry is kept, when an ask arrived on it again
   */
  forget({ keepCallId }: { keepCallId?: string | undefined } = {}): void {
    if (keepCallId !== undefined && this.carrying?.callId === keepCallId) {
      return;
    }
    this.carrying = undefined;
  }

  /**
   * The server answered a carry: recorded for the next sample to act on, unless the page has since moved on from it.
   *
   * @param callId the call it was asked on
   * @param turnId the turn it was asked for
   * @param refused why the server would not carry it, `undefined` when it did
   */
  private answered({ callId, turnId, refused }: { callId: string; turnId: string; refused: string | undefined }): void {
    const carrying = this.carrying;
    if (carrying?.callId !== callId || carrying.turnId !== turnId) {
      return;
    }
    if (refused === undefined) {
      carrying.state = "carried";
      this.seams.journal({ detail: `carried turn ${turnId} to the successor` });
      return;
    }
    carrying.state = "refused";
    this.seams.journal({ detail: `carry refused: ${refused}` });
  }
}
