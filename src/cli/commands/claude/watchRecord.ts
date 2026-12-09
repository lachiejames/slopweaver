/**
 * `claude watch`'s state between ticks: read once at the start of a tick, written once at the end by an unretried
 * compare-and-set against the revision that read returned. The store row is the authority
 * (`claude/watchState.ts`); this module is the shell's two effects around it and the one pure step between.
 *
 * ## A failed read is a DEGRADED tick, never an empty state
 *
 * A read that fails hands the tick the empty state as a planning input only, beside the failure: the sweep then
 * starts from no stored identity and no stored hold, so the touch guard holds every store whose safety this tick did
 * not itself prove. The tick writes no state and recommends no rotation, and says so — which is what separates it
 * from an install whose watch has genuinely never written one.
 */
import type { ClaudeStoreIdentity } from "../../../claude/checkoutIdentity.js";
import { type ClaudeRotationState, selectAccount } from "../../../claude/rotationState.js";
import {
  type ClaudeWatchStateDocument,
  type ClaudeWatchStateError,
  type ClaudeWatchStatePort,
  EMPTY_CLAUDE_WATCH_STATE,
} from "../../../claude/watchState.js";
import type { WatchTickPlan } from "../../../claude/watchTick.js";
import { afterRotation, type ClaudeRotation } from "./watchRotation.js";

/** What a tick read of its state: the document to plan from, the revision to pin to, and the failure if it failed. */
export interface WatchStateRead {
  /** The stored document, or the empty state when the read failed — a planning input then, never an authority. */
  readonly previous: ClaudeWatchStateDocument;
  /** The revision the end-of-tick write pins to; undefined when the read failed, which forbids that write. */
  readonly revision: number | null | undefined;
  readonly failure?: ClaudeWatchStateError;
}

/**
 * Read the watch's state for one tick. A dry run PEEKS, so it never imports the retired file.
 *
 * @param dryRun whether this tick writes nothing
 * @param home the Slopweaver home whose store holds the row
 * @param port where the state is read
 * @returns the document to plan from, its revision, and the failure when the read failed
 */
export async function readWatchState({
  dryRun,
  home,
  port,
}: {
  dryRun: boolean;
  home: string;
  port: ClaudeWatchStatePort;
}): Promise<WatchStateRead> {
  const read = dryRun ? await port.peek({ home }) : await port.read({ home });
  if (read.isErr()) {
    return { failure: read.error, previous: EMPTY_CLAUDE_WATCH_STATE, revision: undefined };
  }
  return { previous: read.value.document, revision: read.value.revision };
}

/**
 * The state the next tick starts from, so it begins with what this one learned.
 *
 * ## Only an IDENTIFIED plan is recorded as selected
 *
 * The record's whole job is to be the answer of last resort, so it may only ever be written from the FIRST
 * answer. Writing a byte-comparison or — worse — the record's own previous value back into itself would make
 * the fallback self-confirming: a guess made once would be re-read next tick as though something had
 * established it, and the retired check-in would then have handed a credential to a store chosen by that guess.
 *
 * **`pinned` does NOT write it either, and that is not an oversight.** It outranks `identified` for the
 * keep-alive question and is still the wrong claim for this record. `selected` means "the store the ACTIVE
 * SLOT is checked out from", which is what the retired check-in handed the slot's credential back to; `pinned` means
 * "the store THIS PROCESS reads", which on a pinned machine is a different keychain item entirely. Writing
 * one as the other would have a check-in copy the default slot's credential over a healthy store — the
 * exact class of destruction the check-in guard exists to prevent.
 *
 * Everything else on the record is carried through untouched. The unavailability holds in particular belong
 * to the trigger, not to this writer, and a keep-alive tick that dropped them would let the fleet flap back
 * onto a plan its own refusal had just held out.
 *
 * @param identities every store's account, as this tick's probes found them
 * @param nowIso this tick's instant, ISO-8601
 * @param plan what this tick concluded, including which source named the active plan
 * @param rotation the recommendation this tick observed, when there was one
 * @param state the rotation record as this tick read it, with expired holds already dropped
 * @returns the whole document the compare-and-set writes
 */
export function nextWatchState({
  identities,
  nowIso,
  plan,
  rotation,
  state,
}: {
  identities: readonly ClaudeStoreIdentity[];
  nowIso: string;
  plan: WatchTickPlan;
  rotation?: ClaudeRotation;
  state: ClaudeRotationState;
}): ClaudeWatchStateDocument {
  const observed =
    plan.activeFrom === "identified" && plan.active !== undefined
      ? selectAccount({
          alias: plan.active,
          nowIso,
          reason: "the provider names this store's account as the one the active slot holds",
          state,
        })
      : state;
  const settled = afterRotation({ plan, state: observed, ...(rotation === undefined ? {} : { rotation }) });
  return { identities, rotation: settled };
}

/**
 * The plan a degraded tick REPORTS: the same plan with its rotation recommendation withheld.
 *
 * A tick whose state read failed, or whose compare-and-set lost to another watch, recorded nothing, so a
 * recommendation it printed would be one no record stands behind — and the plan's own sentence is the line every
 * reader believes. So `rotateTo` is dropped and the sentence says the recommendation was withheld and why.
 *
 * @param plan what the tick decided
 * @returns the plan unchanged when it recommends nothing, else the plan with no recommendation in it
 */
export function planWithoutRecommendation({ plan }: { plan: WatchTickPlan }): WatchTickPlan {
  if (plan.rotateTo === undefined) {
    return plan;
  }
  const { rotateTo: _withheld, ...rest } = plan;
  const why = `a rotation recommendation is withheld, because this tick recorded no watch state — ${plan.outcome.why}`;
  return { ...rest, why };
}

/**
 * The line a degraded tick prints about its state.
 *
 * @param failure why the state could not be read or written
 * @returns the line, naming what this tick did not do because of it
 */
export function watchStateFailureLine({ failure }: { failure: ClaudeWatchStateError }): string {
  return `claude watch: ${failure.message} — this tick wrote no watch state and recommends no rotation`;
}
