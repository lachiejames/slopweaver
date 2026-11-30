/**
 * The bounded wait for the retired register's lock, over a plain fake acquire and a fake clock: a live holder that
 * lets go inside the bound is waited out, one that does not is refused with the bound named and its own words kept,
 * and a dead holder taken over on the first attempt costs no wait at all.
 */
import { describe, expect, it } from "vitest";

import { err, ok, unwrap, unwrapErr } from "#lib/result.js";
import type { OperationLockResult } from "../../../../admit/operationLock.js";
import type { WaitClock } from "../../../../wait/loop.js";
import {
  fenceRetiredWorkstreamRegister,
  RETIRED_REGISTER_MARKER,
} from "../../../../workstreams/store/retiredRegister.js";
import {
  RETIRED_REGISTER_LOCK_WAIT_SECONDS,
  waitForRetiredRegisterLock,
} from "../../../../workstreams/store/retiredRegisterSeams.js";

const HOME = "/acme/home";
const PATH = "/acme/home/workstreams/register.json";
const HELD =
  "held by pid 4242 (51ms old, under the 900000ms stale threshold, and the holder answered signal 0 — it was ALIVE)";

/**
 * A clock whose sleeps advance it instantly, recording each one.
 *
 * @returns the clock and the sleeps it was asked for
 */
function fakeClock(): { readonly clock: WaitClock; readonly sleeps: number[] } {
  let now = 1_000_000;
  const sleeps: number[] = [];
  return {
    clock: {
      nowMs: () => now,
      sleep: ({ ms }) => {
        sleeps.push(ms);
        now += ms;
        return Promise.resolve();
      },
    },
    sleeps,
  };
}

/**
 * An acquire that refuses as held `heldFor` times, then grants, recording each attempt's key.
 *
 * @param heldFor how many attempts are refused before one is granted
 * @param stoleFromPid what the granted handle reports it took over
 * @returns the acquire and the keys it was called with
 */
function scriptedAcquire({ heldFor, stoleFromPid }: { heldFor: number; stoleFromPid?: number }): {
  readonly acquire: (input: { home: string; key: string; nowIso: string }) => OperationLockResult;
  readonly attempts: string[];
} {
  const attempts: string[] = [];
  return {
    acquire: ({ key }) => {
      attempts.push(key);
      if (attempts.length <= heldFor) {
        return err(HELD);
      }
      return ok({ release: () => undefined, stillHeld: () => true, stoleFromPid });
    },
    attempts,
  };
}

describe("waitForRetiredRegisterLock", () => {
  it("waits out a live holder that lets go inside the bound, on the local schedule", async () => {
    const { clock, sleeps } = fakeClock();
    const { acquire, attempts } = scriptedAcquire({ heldFor: 2 });
    const held = await waitForRetiredRegisterLock({
      acquire,
      clock,
      home: HOME,
      nowIso: () => "2026-11-30T00:00:00.000Z",
    });

    expect(unwrap(held).stoleFromPid).toBe(undefined);
    expect(attempts).toEqual(["workstreams-register", "workstreams-register", "workstreams-register"]);
    expect(sleeps).toEqual([1_000, 2_000]);
  });

  it("refuses once the bound runs out, naming the bound and keeping the holder's own words", async () => {
    const { clock, sleeps } = fakeClock();
    const { acquire, attempts } = scriptedAcquire({ heldFor: Number.POSITIVE_INFINITY });
    const held = await waitForRetiredRegisterLock({
      acquire,
      clock,
      home: HOME,
      nowIso: () => "2026-11-30T00:00:00.000Z",
    });

    expect(RETIRED_REGISTER_LOCK_WAIT_SECONDS).toBe(8);
    expect(unwrapErr(held)).toBe(
      `waited 8s and it was still held, so the wait ran out — the last attempt said: ${HELD}`,
    );
    expect(attempts.length).toBe(4);
    expect(sleeps).toEqual([1_000, 2_000, 5_000]);
  });

  it("takes over a dead holder on the first attempt, with no wait", async () => {
    const { clock, sleeps } = fakeClock();
    const { acquire } = scriptedAcquire({ heldFor: 0, stoleFromPid: 999 });
    const held = await waitForRetiredRegisterLock({
      acquire,
      clock,
      home: HOME,
      nowIso: () => "2026-11-30T00:00:00.000Z",
    });

    expect(unwrap(held).stoleFromPid).toBe(999);
    expect(sleeps).toEqual([]);
  });
});

describe("the fence over the bounded wait", () => {
  /**
   * Fence seams whose lock is the bounded wait over `acquire`, the tombstone already standing.
   *
   * @param acquire one whole no-wait attempt
   * @returns the outcome of one fence and how many times the tombstone was inspected
   */
  async function fenceOnce({
    acquire,
  }: {
    acquire: (input: { home: string; key: string; nowIso: string }) => OperationLockResult;
  }): Promise<{
    readonly outcome: Awaited<ReturnType<typeof fenceRetiredWorkstreamRegister>>;
    readonly inspected: number;
  }> {
    const { clock } = fakeClock();
    let inspected = 0;
    const outcome = await fenceRetiredWorkstreamRegister({
      home: HOME,
      seams: {
        inspect: () => {
          inspected += 1;
          return {
            entries: ["RETIRED"],
            kind: "directory",
            marker: { contents: RETIRED_REGISTER_MARKER, kind: "file" },
          };
        },
        lock: ({ home }) =>
          waitForRetiredRegisterLock({ acquire, clock, home, nowIso: () => "2026-11-30T00:00:00.000Z" }),
        makeDirectory: () => undefined,
        syncDirectory: () => undefined,
        syncFile: () => undefined,
        writeMarker: () => undefined,
      },
    });
    return { inspected, outcome };
  }

  it("stands the tombstone once a contended lock is acquired", async () => {
    const { inspected, outcome } = await fenceOnce({ acquire: scriptedAcquire({ heldFor: 3 }).acquire });

    expect(unwrap(outcome)).toBe(undefined);
    expect(inspected).toBe(1);
  });

  it("refuses as the store unavailable when the bound runs out, inspecting nothing", async () => {
    const { inspected, outcome } = await fenceOnce({
      acquire: scriptedAcquire({ heldFor: Number.POSITIVE_INFINITY }).acquire,
    });
    const error = unwrapErr(outcome);

    expect(error.code).toBe("WORKSTREAM_STORE_UNAVAILABLE");
    expect(error.message).toBe(
      `the store could not take the workstreams-register lock to fence ${PATH}: waited 8s and it was still held, so the wait ran out — the last attempt said: ${HELD}`,
    );
    expect(inspected).toBe(0);
  });
});
