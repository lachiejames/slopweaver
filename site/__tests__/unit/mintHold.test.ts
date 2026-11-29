/*
 * A call being minted holds the rebuild swap: a follow-on press after the 90-minute limit holding no lease would let
 * the refresh round signal the server tree with `talk offer` mid-composition. The round
 * holds while any unexpired `calls/*.json` stands (`scripts/docs-site.sh` `live_calls`), so this watches that file
 * over a real hold directory: there while the mint runs, gone after one that did not open, one lease under the id the
 * call opened under after one that did, which that call's hang-up then ends.
 */
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { endCallLease } from "../../lib/callLeaseFile";
import { CALL_LEASE_MS } from "../../lib/consoleHold";
import { heldWhileMinting } from "../../lib/mintHold";

const BOUND_MS = 300_000;
const NOW_MS = 1_000_000;
/** The shape `randomUUID()` mints, the only id the beat route accepts. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mint-hold-"));
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

/** Every lease standing in the hold directory, as the round's `jq` would read it. */
function leases(): readonly { callId: string; untilMs: number }[] {
  const calls = join(dir, "calls");
  return readdirSync(calls)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(calls, name), "utf8")) as { callId: string; untilMs: number });
}

describe("heldWhileMinting", () => {
  it("stands a lease for the whole bound while the mint runs, under the id the mint is handed", async () => {
    const seen = await heldWhileMinting({
      boundMs: BOUND_MS,
      dir,
      mint: ({ callId }) => Promise.resolve({ callId, standing: leases() }),
      nowMs: () => NOW_MS,
      opened: () => false,
    });
    expect(seen.standing).toEqual([{ callId: seen.callId, untilMs: NOW_MS + BOUND_MS + CALL_LEASE_MS }]);
  });

  it("ends the lease at once when the mint did not open a call", async () => {
    await heldWhileMinting({
      boundMs: BOUND_MS,
      dir,
      mint: () => Promise.resolve("refused"),
      nowMs: () => NOW_MS,
      opened: () => false,
    });
    expect(leases()).toEqual([]);
    // A mint that never opened leaves no hang-up marker either: no page ever beat for it.
    expect(readdirSync(join(dir, "calls"))).toEqual([]);
  });

  it("ends the lease when the mint throws, and lets the throw through", async () => {
    await expect(
      heldWhileMinting({
        boundMs: BOUND_MS,
        dir,
        mint: () => Promise.reject(new Error("the handshake threw")),
        nowMs: () => NOW_MS,
        opened: () => true,
      }),
    ).rejects.toThrow("the handshake threw");
    expect(leases()).toEqual([]);
  });

  it("leaves an opened call one lease's worth, under the id it opened under, the id the page beats under", async () => {
    let clock = NOW_MS;
    const openedAs = await heldWhileMinting({
      boundMs: BOUND_MS,
      dir,
      mint: ({ callId }) => {
        clock = NOW_MS + 5_000;
        return Promise.resolve(callId);
      },
      nowMs: () => clock,
      opened: () => true,
    });
    expect(leases()).toEqual([{ callId: openedAs, untilMs: NOW_MS + 5_000 + CALL_LEASE_MS }]);
  });

  it("leaves no lease once the opened call's hang-up removes its own", async () => {
    const openedAs = await heldWhileMinting({
      boundMs: BOUND_MS,
      dir,
      mint: ({ callId }) => Promise.resolve(callId),
      nowMs: () => NOW_MS,
      opened: () => true,
    });
    await endCallLease({ callId: openedAs, dir });
    expect(leases()).toEqual([]);
    expect(readdirSync(join(dir, "calls"))).toEqual([`${openedAs}.ended`]);
  });

  it("leaves no lease past the hang-up when cutting the opened call's lease fails", async () => {
    const calls = join(dir, "calls");
    let openedAs = "";
    try {
      openedAs = await heldWhileMinting({
        boundMs: BOUND_MS,
        dir,
        // The cut writes a fresh file into `calls/`, so a directory that refuses new files makes that one write fail.
        mint: ({ callId }) => {
          chmodSync(calls, 0o500);
          return Promise.resolve(callId);
        },
        nowMs: () => NOW_MS,
        opened: () => true,
      });
    } finally {
      chmodSync(calls, 0o700);
    }
    expect(leases()).toEqual([{ callId: openedAs, untilMs: NOW_MS + BOUND_MS + CALL_LEASE_MS }]);
    await endCallLease({ callId: openedAs, dir });
    expect(leases()).toEqual([]);
  });

  it("runs the mint unheld on a server started with no hold directory, still handing it a call id", async () => {
    const openedAs = await heldWhileMinting({
      boundMs: BOUND_MS,
      dir: undefined,
      mint: ({ callId }) => Promise.resolve(callId),
      nowMs: () => NOW_MS,
      opened: () => true,
    });
    expect(openedAs).toMatch(UUID);
  });

  it("still mints when the lease cannot be written", async () => {
    const answer = await heldWhileMinting({
      boundMs: BOUND_MS,
      dir: join(dir, "missing", "\u0000"),
      mint: () => Promise.resolve("open"),
      nowMs: () => NOW_MS,
      opened: () => true,
    });
    expect(answer).toBe("open");
  });
});
