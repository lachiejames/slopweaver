/**
 * A plan call's carry (`PlanCall`, `./talkPlanCall.ts`): claiming its one running Codex turn for the successor a context
 * rollover is about to open, interrupting it, and starting a turn carried from the call it replaced. What may be
 * carried, and why, is `./talkPlanCarry.ts`. Methods only — the state is `./talkPlanCallBase.ts`'s.
 */
import { err, type Result } from "neverthrow";

import { PLAN_CALL_LIMITS } from "./planCallContract";
import { PlanCallTools } from "./talkPlanCallTools";
import { type CarriedTurn, type PlanCarryError, PlanCarryErrors } from "./talkPlanCarry";
import { fateOf } from "./talkPlanProtocol";
import { interruptTurns } from "./talkPlanTurns";

/** A plan call's carry, above its tool relay. */
export abstract class PlanCallCarry extends PlanCallTools {
  /**
   * Carry a running turn to the successor a context rollover is about to open: the page asks only when the turn is its
   * floor's one hold, and this call checks it again against what it read. From here the turn's answer is never handed
   * to this call's voice; the caller holds the carry, then {@link interruptCarried}.
   *
   * @param turnId the turn the page saw running alone
   * @returns the turn and its exact input, or why it cannot be carried
   */
  carryTurn({ turnId }: { turnId: string }): Result<CarriedTurn, PlanCarryError> {
    if (this.ended || this.surface !== "voice" || this.threadId === undefined) {
      return err(PlanCarryErrors.callGone({ why: this.ended ? "the call has ended" : "no voice thread runs" }));
    }
    return this.carries.claim({ running: this.runningTurns, turnId });
  }

  /**
   * Interrupt a turn {@link carryTurn} carried, as a nudge interrupts one (an interrupted turn owes the voice no line,
   * `./talkPlanTurnOutcome.ts`): left running until the page releases the call, it could begin a tool the successor
   * would then run a second time. The carry stands only once the interrupt is confirmed AND the turn began nothing
   * that may not run twice between its claim and that confirmation; otherwise it is given up — the turn's answer is
   * this voice's again. Its input is read as it stands once stopped, so a message steered in after the claim is
   * carried too.
   *
   * @param turnId the carried turn
   * @returns the input to start on the successor, or why the carry was given up
   */
  async interruptCarried({ turnId }: { turnId: string }): Promise<Result<CarriedTurn, PlanCarryError>> {
    const threadId = this.threadId;
    if (this.ended || threadId === undefined || !this.carries.wasCarried({ turnId })) {
      return err(PlanCarryErrors.callGone({ why: "the call has ended or the turn is not carried" }));
    }
    const request = (input: { method: string; params: unknown; timeoutMs: number }) => this.request(input);
    const { interrupted } = await interruptTurns({ request, threadId, turnIds: [turnId] });
    const stands = this.carries.sinceClaim({ turnId });
    if (stands.isOk() && !interrupted.includes(turnId)) {
      this.carries.release({ turnId });
      return err(PlanCarryErrors.notStopped({ turnId }));
    }
    if (stands.isErr()) {
      this.carries.release({ turnId });
    }
    return stands;
  }

  /**
   * Start a turn carried from the call this one replaced, on this call's fresh thread, with exactly the input it had
   * there: its answer reaches the voice as any hand-off's does. A start that fails is said as the call's `error`, so
   * the silence the voice was told to keep carries a reason.
   *
   * @param texts the carried turn's input, every text part in order
   */
  async startCarried({ texts }: { texts: readonly string[] }): Promise<void> {
    const threadId = this.threadId;
    if (this.ended || threadId === undefined) {
      return;
    }
    // Read through a function after the await: the call may end while the start is in flight, and a bare read here
    // would be narrowed to the `false` the check above left it.
    const live = (): boolean => !this.ended;
    const input = texts.map((text) => ({ text, type: "text" }));
    const started = await this.request({
      method: "turn/start",
      params: { input, threadId },
      timeoutMs: PLAN_CALL_LIMITS.nudgeStepMs,
    });
    if (started.kind !== "result" && live()) {
      const message = `the request carried from the call before this one did not start: ${fateOf({ outcome: started })}`;
      this.emit({ event: { kind: "error", message } });
    }
  }
}
