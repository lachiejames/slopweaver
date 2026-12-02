/**
 * One line into a supervisor chair the desktop app hosts, through the session harness — the app half of the chair's
 * typist, beside `./supervisorDelivery.ts`'s cmux reach. Only the chair's own courier delivers here
 * (`../cli/commands/talk/courierRun.ts`): the harness it is handed is the guarded one, whose message arrow sends a
 * session's line to itself and holds every other arrow into the chair, so a console or a worker that reached this
 * would type nothing (`docs/session-harness/lifetime-tripwires.md`).
 *
 * The line is delivered `later`: it waits behind whatever turn the chair is running and never interrupts it, the way
 * the owner's own words would be queued. Never `turn` (which may stop a running turn) or `now`.
 */
import type { SessionDelivery, SessionHarness } from "../sessionHarness/sessionHarness.js";
import { type Delivery, type DeliveryVia, deliveryOfDisposition, deliveryOfHarnessError } from "./deliveryOutcome.js";

/** How a line reaches an app chair: queued behind its running turn, never interrupting it. */
export const APP_CHAIR_DELIVERY: SessionDelivery = "later";

/**
 * Resolve the app chair by its handle and deliver one line to it, recording what became of it. Never a throw: every
 * harness failure is a {@link Delivery} through `deliveryOfHarnessError`.
 *
 * @param harness the guarded app harness — named explicitly by the caller, never a default
 * @param handle the chair's `app:<id>` handle, named in every delivery sentence
 * @param line the one line to deliver
 * @param nowIso the clock each delivery is stamped by
 * @param via which process delivers it
 * @returns the delivery to record
 */
export async function deliverLineToAppChair({
  harness,
  handle,
  line,
  nowIso,
  via,
}: {
  harness: SessionHarness;
  handle: string;
  line: string;
  nowIso: () => string;
  via: DeliveryVia;
}): Promise<Delivery> {
  const resolved = await harness.resolve({ handle });
  if (resolved.isErr()) {
    return deliveryOfHarnessError({ atIso: nowIso(), error: resolved.error, targetLabel: handle, via });
  }
  const sent = await harness.message({ delivery: APP_CHAIR_DELIVERY, target: resolved.value, text: line });
  if (sent.isErr()) {
    return deliveryOfHarnessError({ atIso: nowIso(), error: sent.error, targetLabel: handle, via });
  }
  return deliveryOfDisposition({ atIso: nowIso(), disposition: sent.value.disposition, targetLabel: handle, via });
}
