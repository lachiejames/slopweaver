/*
 * What quitting the app does to the sessions it hosts: how many a press would end mid-work (the fleet page's own
 * "working"), and the one `app-quit` event per ledger home the quit writes, naming each session and why.
 */
import { describe, expect, it } from "vitest";

import type { AppToolFact } from "../../src/pictureWire";
import { appQuitBatches, WORKING_IDLE_WINDOW_MS, workingSessionCount } from "../../src/sessionQuit";
import { reduceRegistry } from "../../src/sessionRegistry";
import { EMPTY_REGISTRY, type RegistryEntry, type SessionRegistry } from "../../src/sessionRegistryShape";

const AT = "2026-12-04T10:00:00.000Z";
const NOW_MS = Date.parse(AT);

/** A registry holding one prepared session per id, each `starting`. */
function hosting({ ids }: { ids: readonly string[] }): SessionRegistry {
  return ids.reduce(
    (held, sessionId) =>
      reduceRegistry({
        event: {
          atIso: AT,
          kind: "prepared",
          launchToken: `token-${sessionId}`,
          sessionId,
          spec: {
            codexHome: "/home/codex",
            directory: "/work/acme",
            judgedInstanceId: "instance-a",
            ledgerKey: `key-${sessionId}`,
            title: sessionId,
            vendor: "codex",
          },
        },
        registry: held,
      }).registry,
    EMPTY_REGISTRY,
  );
}

/** The registry with one entry's state and facts set as a test needs them. */
function withSession({
  registry,
  sessionId,
  state,
  inFlight = 0,
  lastActivityAtIso,
}: {
  registry: SessionRegistry;
  sessionId: string;
  state: RegistryEntry["snapshot"]["state"];
  inFlight?: number;
  lastActivityAtIso?: string;
}): SessionRegistry {
  const entry = registry.get(sessionId)!;
  const call: AppToolFact = {
    lastObservedAtIso: AT,
    startedAtIso: AT,
    status: "in_progress",
    toolCallId: "c",
    toolKind: "execute",
  };
  const facts: RegistryEntry["facts"] = {
    ...entry.facts,
    inFlight: Array.from({ length: inFlight }, () => call),
    ...(lastActivityAtIso === undefined ? {} : { lastActivityAtIso }),
  };
  const next = new Map(registry);
  next.set(sessionId, { ...entry, facts, snapshot: { ...entry.snapshot, state } });
  return next;
}

describe("workingSessionCount", () => {
  it("counts starting and running sessions, and an idle one with a call in flight or one inside the idle window", () => {
    let registry = hosting({ ids: ["a", "b", "c", "d", "e", "f"] });
    registry = withSession({ registry, sessionId: "a", state: "starting" });
    registry = withSession({ registry, sessionId: "b", state: "running" });
    registry = withSession({ inFlight: 1, registry, sessionId: "c", state: "idle" });
    registry = withSession({
      lastActivityAtIso: new Date(NOW_MS - WORKING_IDLE_WINDOW_MS + 1000).toISOString(),
      registry,
      sessionId: "d",
      state: "idle",
    });
    registry = withSession({
      lastActivityAtIso: new Date(NOW_MS - WORKING_IDLE_WINDOW_MS).toISOString(),
      registry,
      sessionId: "e",
      state: "idle",
    });
    registry = withSession({ registry, sessionId: "f", state: "failed" });
    expect(workingSessionCount({ nowMs: NOW_MS, registry })).toBe(4);
  });

  it("counts none for an empty app, or one whose sessions are stopping, closed or quiet", () => {
    expect(workingSessionCount({ nowMs: NOW_MS, registry: EMPTY_REGISTRY })).toBe(0);
    let registry = hosting({ ids: ["a", "b", "c"] });
    registry = withSession({ registry, sessionId: "a", state: "stopping" });
    registry = withSession({ registry, sessionId: "b", state: "closed" });
    registry = withSession({ registry, sessionId: "c", state: "idle" });
    expect(workingSessionCount({ nowMs: NOW_MS, registry })).toBe(0);
  });
});

describe("appQuitBatches", () => {
  it("counts an update's sessions in another home on the default home's event, which the update verb reads", () => {
    const batches = appQuitBatches({
      atIso: AT,
      cause: { reason: "update", updateId: "u-1" },
      sessions: [{ ledgerHome: "/tmp/other-home", ledgerKey: "key-c", sessionId: "c" }],
    });
    expect(batches).toEqual([
      {
        event: { elsewhere: 1, kind: "app-quit", reason: "update", sessions: [], tsIso: AT, updateId: "u-1" },
        ledgerHome: undefined,
      },
      {
        event: {
          kind: "app-quit",
          reason: "update",
          sessions: [{ sessionId: "c", sessionKey: "key-c" }],
          tsIso: AT,
          updateId: "u-1",
        },
        ledgerHome: "/tmp/other-home",
      },
    ]);
  });

  it("never counts another home's sessions on a relaunch, which has no update record to carry them", () => {
    const batches = appQuitBatches({
      atIso: AT,
      cause: { reason: "relaunch", updateId: undefined },
      sessions: [
        { ledgerHome: undefined, ledgerKey: "key-a", sessionId: "a" },
        { ledgerHome: "/tmp/other-home", ledgerKey: "key-c", sessionId: "c" },
      ],
    });
    expect(batches.map((batch) => batch.event)).toEqual([
      { kind: "app-quit", reason: "relaunch", sessions: [{ sessionId: "a", sessionKey: "key-a" }], tsIso: AT },
      { kind: "app-quit", reason: "relaunch", sessions: [{ sessionId: "c", sessionKey: "key-c" }], tsIso: AT },
    ]);
  });

  it("writes one event per ledger home, the default home first, each naming its sessions and the update's id", () => {
    const batches = appQuitBatches({
      atIso: AT,
      cause: { reason: "update", updateId: "u-1" },
      sessions: [
        { ledgerHome: "/tmp/test-home", ledgerKey: "key-c", sessionId: "c" },
        { ledgerHome: undefined, ledgerKey: "key-a", sessionId: "a" },
        { ledgerHome: undefined, ledgerKey: "key-b", sessionId: "b" },
      ],
    });
    expect(batches).toEqual([
      {
        event: {
          kind: "app-quit",
          reason: "update",
          sessions: [
            { sessionId: "a", sessionKey: "key-a" },
            { sessionId: "b", sessionKey: "key-b" },
          ],
          tsIso: AT,
          updateId: "u-1",
          elsewhere: 1,
        },
        ledgerHome: undefined,
      },
      {
        event: {
          kind: "app-quit",
          reason: "update",
          sessions: [{ sessionId: "c", sessionKey: "key-c" }],
          tsIso: AT,
          updateId: "u-1",
        },
        ledgerHome: "/tmp/test-home",
      },
    ]);
  });

  it("writes an update's event naming no session, so its record says zero rather than unknown", () => {
    expect(appQuitBatches({ atIso: AT, cause: { reason: "update", updateId: "u-1" }, sessions: [] })).toEqual([
      {
        event: { kind: "app-quit", reason: "update", sessions: [], tsIso: AT, updateId: "u-1" },
        ledgerHome: undefined,
      },
    ]);
  });

  it("writes nothing for a plain quit or a relaunch that ends no session, and never an update id on one", () => {
    expect(appQuitBatches({ atIso: AT, cause: { reason: "quit", updateId: undefined }, sessions: [] })).toEqual([]);
    const relaunch = appQuitBatches({
      atIso: AT,
      cause: { reason: "relaunch", updateId: "stray" },
      sessions: [{ ledgerHome: undefined, ledgerKey: "key-a", sessionId: "a" }],
    });
    expect(relaunch).toEqual([
      {
        event: { kind: "app-quit", reason: "relaunch", sessions: [{ sessionId: "a", sessionKey: "key-a" }], tsIso: AT },
        ledgerHome: undefined,
      },
    ]);
  });
});
