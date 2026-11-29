/**
 * A call being MINTED holds the console's rebuild swap, the way a live call's page beat does — `consoleHold.ts`
 * names the incident and {@link mintLeaseOf} the bound. Separate from the route so a test drives it over a real
 * hold directory and watches the lease file itself.
 */
import { randomUUID } from "node:crypto";

import { removeCallLease, writeCallLease } from "./callLeaseFile";
import { leaseOf, mintLeaseOf } from "./consoleHold";

/**
 * Run a mint under a call lease. The call's id is chosen HERE, before anything is spawned, and handed to the mint to
 * open the call under, so one id names the call from the press to its hang-up: the lease is written under it, and
 * awaited, BEFORE the mint starts — so before `talk offer` is spawned — and the page beats and hangs up under the same
 * id, which ends that very lease. A mint that opened a call cuts its lease to one lease's worth for the page's beats
 * to keep up; a cut that fails leaves the longer lease, which those beats rewrite and the hang-up still ends. Any
 * other outcome, a throw included, ends the lease at once, leaving no hang-up marker, since no page beats for a call
 * that never opened. The mint's writes START the call's life, so unlike a live beat they never yield to a hang-up
 * marker (`callLeaseFile.ts`). A lease that cannot be written never stops the call: the
 * hold protects the call, not the reverse.
 *
 * @param dir the hold directory the server was started with, or `undefined` for a server with no rebuild to hold
 * @param boundMs the longest the mint can take
 * @param mint composes and opens the call under the id it is handed, `talk offer` spawned inside it
 * @param nowMs the clock the leases are stamped from
 * @returns whatever the mint returned
 */
export async function heldWhileMinting<T>({
  dir,
  boundMs,
  mint,
  opened,
  nowMs,
}: {
  dir: string | undefined;
  boundMs: number;
  mint: (call: { callId: string }) => Promise<T>;
  /** Whether the mint's result is a call that opened, whose lease its page's beats then keep. */
  opened: (result: T) => boolean;
  nowMs: () => number;
}): Promise<T> {
  const callId = randomUUID();
  if (dir === undefined) {
    return mint({ callId });
  }
  const held = await writeCallLease({ dir, lease: mintLeaseOf({ boundMs, callId, nowMs: nowMs() }) }).then(
    () => true,
    () => false,
  );
  let keep = false;
  try {
    const result = await mint({ callId });
    keep = opened(result);
    return result;
  } finally {
    if (held) {
      const settle = keep
        ? writeCallLease({ dir, lease: leaseOf({ callId, nowMs: nowMs() }) })
        : removeCallLease({ callId, dir });
      await settle.catch(() => undefined);
    }
  }
}
