/**
 * What `hand push` decides over: everything outstanding on the owner right now — the open hand steps the owner has
 * not snoozed (`./pushAwake.ts`), and the asks standing `waiting` on them — ranked the one way every surface shares.
 * Split out of `./push.ts` along that seam: this half READS and ranks, and the verb there decides, delivers and records.
 */
import { err, ok, type Result } from "#lib/result.js";
import {
  handStepSubject,
  type PushSubject,
  type WaitingAskPremise,
  waitingAskSubject,
} from "../../../hand/push/select.js";
import type { HandStep } from "../../../hand/step.js";
import type { AskLedgerError } from "../../../live/ask/errors.js";
import { foldAskLifecycle, parseAskLifecycleLog } from "../../../live/ask/lifecycle.js";
import type { AskLifecyclePort } from "../../../live/ask/ports.js";
import { blockedAsks } from "../../../live/turn/blockedOnHuman.js";
import { rankWaiting } from "../../../waiting/rank.js";

/**
 * Every ask standing `waiting` on the owner, as this lane's own premise.
 *
 * A `ready-to-resume` row is deliberately NOT a subject: the owner has already done that one, and what is owed is a
 * re-dispatch by a session rather than anything of the owner's.
 *
 * A home that never captured an ask yields NO subjects. A ledger the store cannot give is a refusal: the verb ends
 * with the ledger's message rather than push as though nothing waited.
 *
 * @param asks the ask lifecycle port
 * @param home the state home
 * @returns the waiting asks, as premises, or the ledger's refusal
 */
export async function waitingAskPremises({
  asks,
  home,
}: {
  asks: AskLifecyclePort;
  home: string;
}): Promise<Result<readonly WaitingAskPremise[], AskLedgerError>> {
  const text = await asks.readAll({ home });
  if (text.isErr()) {
    return err(text.error);
  }
  const parsed = parseAskLifecycleLog({ text: text.value });
  return ok(
    blockedAsks({ folded: foldAskLifecycle({ events: parsed.events }) })
      .filter((ask) => ask.standing === "waiting" && ask.blocked.need !== "other")
      .map((ask) => ({
        headline: ask.blocked.what,
        id: `${ask.channel}/${ask.messageTs}`,
        kind: ask.blocked.need === "sign-in" ? ("sign-in" as const) : ("go-ahead" as const),
      })),
  );
}

/**
 * Everything outstanding on the owner right now, RANKED: what blocks a colleague first, then the fleet's own stopped
 * work, then check-ins — the one ranking every surface shares. Within a tier, hand steps before asks and each
 * register's oldest first, as before.
 *
 * @param steps the open hand steps, oldest first
 * @param asks the asks standing waiting on the owner
 * @returns the subjects, in the order the lane shows them
 */
export function outstandingSubjects({
  steps,
  asks,
}: {
  steps: readonly HandStep[];
  asks: readonly WaitingAskPremise[];
}): readonly PushSubject[] {
  return rankWaiting({
    items: [...steps.map((step) => handStepSubject({ step })), ...asks.map((ask) => waitingAskSubject({ ask }))],
    tierOf: (subject) => subject.tier,
  });
}
