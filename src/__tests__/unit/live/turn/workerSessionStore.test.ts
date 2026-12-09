/**
 * The worker's own "which visible session am I" record — the one fact the loop's sweep needs to render a
 * dispatched worker's card from its transcript instead of its terminal screen — as a `slack-worker-sessions` store
 * row, over the in-memory fake: its announcement, its generation binding, its one-time import, the indexed lookup by
 * session id the bot-turn hook makes, and its outage and conflict refusals.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { appendAskLifecycleEvent, ensureCapturedAskLifecycle } from "../../../../live/ask/store.js";
import type { FreshDispatchRecord } from "../../../../live/turn/dispatch.js";
import type { TurnStores } from "../../../../live/turn/ports.js";
import { TurnRecordErrors } from "../../../../live/turn/turnRecordErrors.js";
import {
  announceWorkerSession,
  currentGenerationWorkerSession,
  type WorkerSessionRecord,
} from "../../../../live/turn/workerSessionStore.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { inMemoryTurnStores } from "../../../turnStoresFake.js";

const ASK = { channel: "C0SYN000009", messageTs: "1789344513.735589", threadTs: "1789344513.735589" };
const KEY = "C0SYN000009-1789344513.735589";

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh throwaway home and fresh in-memory stores over it. */
const freshWorld = (): { home: string } & ReturnType<typeof inMemoryTurnStores> => {
  const home = mkdtempSync(join(tmpdir(), "worker-session-"));
  fixtureDirs.push(home);
  return { home, ...inMemoryTurnStores({ now: () => new Date("2026-09-14T00:30:00.000Z") }) };
};

const dispatchRecord = ({ leaseExpiresAt }: { leaseExpiresAt: string }): FreshDispatchRecord => ({
  askPermalink: "https://example.slack.com/archives/C0SYN000009/p1789344513735589",
  briefPath: "/tmp/brief.json",
  channel: ASK.channel,
  decision: {
    confidence: "high",
    needs: [],
    rationale: "a live investigation is needed",
    response: "respond",
    schemaVersion: 1,
    tier: "fresh-visible-session",
    truthMode: "none",
  },
  dispatchId: "d-1",
  execution: { mode: "continuous-drain", supervisorHost: "claude-code" },
  leaseExpiresAt,
  messageTs: ASK.messageTs,
  schemaVersion: 4,
  session: {
    cwd: "/repo",
    endpointHandle: "surface:1",
    endpointId: "s-1",
    handle: "workspace:195",
    harness: "cmux",
    host: "claude-code",
    sessionId: "w-195",
    sessionName: "ask-worker",
  },
  threadTs: ASK.threadTs,
});

/**
 * Dispatch this ask for real — the record AND the ask-lifecycle event, because `currentGenerationDispatchRecord`
 * binds a record to the log's own current `dispatched` event and a record written without one reads as no dispatch.
 */
const dispatchFor = async ({
  home,
  leaseExpiresAt,
  stores,
}: {
  home: string;
  leaseExpiresAt: string;
  stores: TurnStores;
}): Promise<void> => {
  const record = dispatchRecord({ leaseExpiresAt });
  const asks = stores.askLedgers.asks;
  unwrap(await ensureCapturedAskLifecycle({ askIdentity: ASK, asks, home, surface: "channel", userId: "U1" }));
  unwrap(
    await appendAskLifecycleEvent({
      asks,
      event: {
        ...ASK,
        decision: record.decision,
        kind: "dispatched",
        leaseExpiresAt,
        tier: "fresh-visible-session",
        tsIso: "2026-09-14T00:09:00.000Z",
      },
      home,
    }),
  );
  unwrap(await stores.turnRecords.dispatches.write({ home, record }));
};

const WORKER: WorkerSessionRecord = {
  cwd: "/repo",
  host: "claude-code",
  leaseExpiresAt: "2026-09-14T02:09:00.000Z",
  recordedAtIso: "2026-09-14T00:10:00.000Z",
  sessionId: "sess-abc",
};

/** Write a retired `live/slack/worker-sessions/<askKey>.json` file holding `text`. */
const seedLegacyWorker = ({ home, text }: { home: string; text: string }): string => {
  const dir = join(home, "live", "slack", "worker-sessions");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${KEY}.json`);
  writeFileSync(path, text);
  return path;
};

describe("announceWorkerSession", () => {
  it("records the worker's host, session id and cwd against the current lease", async () => {
    const { home, stores } = freshWorld();
    await dispatchFor({ home, leaseExpiresAt: "2026-09-14T02:09:00.000Z", stores });
    const wrote = await announceWorkerSession({
      askIdentity: ASK,
      cwd: "/repo/worktrees/ask-195",
      home,
      nowIso: "2026-09-14T00:10:52.709Z",
      session: { host: "claude-code", id: "sess-abc" },
      stores,
    });
    expect(wrote).toBe(true);
    expect(unwrap(await currentGenerationWorkerSession({ askIdentity: ASK, home, stores }))).toEqual({
      cwd: "/repo/worktrees/ask-195",
      host: "claude-code",
      leaseExpiresAt: "2026-09-14T02:09:00.000Z",
      recordedAtIso: "2026-09-14T00:10:52.709Z",
      sessionId: "sess-abc",
    });
  });

  it("writes nothing for an ask with no dispatch record — an inline turn calls `turn status` too", async () => {
    const { home, stores } = freshWorld();
    const wrote = await announceWorkerSession({
      askIdentity: ASK,
      cwd: "/repo",
      home,
      nowIso: "2026-09-14T00:10:52.709Z",
      session: { host: "claude-code", id: "sess-abc" },
      stores,
    });
    expect(wrote).toBe(false);
    expect(unwrap(await currentGenerationWorkerSession({ askIdentity: ASK, home, stores }))).toBe(undefined);
  });

  it("writes nothing for an `explicit` host, whose id is a session URL and names no transcript", async () => {
    const { home, stores } = freshWorld();
    await dispatchFor({ home, leaseExpiresAt: "2026-09-14T02:09:00.000Z", stores });
    const wrote = await announceWorkerSession({
      askIdentity: ASK,
      cwd: "/repo",
      home,
      nowIso: "2026-09-14T00:10:52.709Z",
      session: { host: "explicit", id: "https://example.invalid/session/1" },
      stores,
    });
    expect(wrote).toBe(false);
    expect(unwrap(await currentGenerationWorkerSession({ askIdentity: ASK, home, stores }))).toBe(undefined);
  });

  it("overwrites its own earlier announcement, so a re-seated session is the one the sweep reads", async () => {
    const { home, stores } = freshWorld();
    await dispatchFor({ home, leaseExpiresAt: "2026-09-14T02:09:00.000Z", stores });
    for (const id of ["sess-first", "sess-second"]) {
      await announceWorkerSession({
        askIdentity: ASK,
        cwd: "/repo",
        home,
        nowIso: "2026-09-14T00:20:00.000Z",
        session: { host: "claude-code", id },
        stores,
      });
    }
    expect(unwrap(await currentGenerationWorkerSession({ askIdentity: ASK, home, stores }))!.sessionId).toBe(
      "sess-second",
    );
  });
});

describe("currentGenerationWorkerSession — generation binding", () => {
  it("refuses a record left over from an earlier dispatch of the SAME ask", async () => {
    const { home, stores } = freshWorld();
    await dispatchFor({ home, leaseExpiresAt: "2026-09-14T02:09:00.000Z", stores });
    await announceWorkerSession({
      askIdentity: ASK,
      cwd: "/repo",
      home,
      nowIso: "2026-09-14T00:10:00.000Z",
      session: { host: "claude-code", id: "sess-old" },
      stores,
    });
    // The ask is re-dispatched: a new generation, a new lease, and the old worker's record must not be read
    // as this one's — its transcript belongs to a session that is no longer answering this ask.
    await dispatchFor({ home, leaseExpiresAt: "2026-09-14T04:30:00.000Z", stores });
    expect(unwrap(await currentGenerationWorkerSession({ askIdentity: ASK, home, stores }))).toBe(undefined);
  });

  it("is undefined when no record was ever written", async () => {
    const { home, stores } = freshWorld();
    await dispatchFor({ home, leaseExpiresAt: "2026-09-14T02:09:00.000Z", stores });
    expect(unwrap(await currentGenerationWorkerSession({ askIdentity: ASK, home, stores }))).toBe(undefined);
  });

  it("is undefined for an imported file that is not JSON, rather than refusing", async () => {
    const { home, stores } = freshWorld();
    seedLegacyWorker({ home, text: "{not json" });
    await dispatchFor({ home, leaseExpiresAt: "2026-09-14T02:09:00.000Z", stores });
    expect(unwrap(await currentGenerationWorkerSession({ askIdentity: ASK, home, stores }))).toBe(undefined);
  });

  it("is undefined for a record missing its session id", async () => {
    const { home, stores } = freshWorld();
    seedLegacyWorker({ home, text: JSON.stringify({ ...WORKER, sessionId: "" }) });
    await dispatchFor({ home, leaseExpiresAt: "2026-09-14T02:09:00.000Z", stores });
    expect(unwrap(await currentGenerationWorkerSession({ askIdentity: ASK, home, stores }))).toBe(undefined);
  });
});

describe("the worker-session port", () => {
  it("imports the retired file once, and a later edit to that file is never read", async () => {
    const { home, stores } = freshWorld();
    const path = seedLegacyWorker({ home, text: JSON.stringify(WORKER) });
    await dispatchFor({ home, leaseExpiresAt: "2026-09-14T02:09:00.000Z", stores });

    expect(unwrap(await currentGenerationWorkerSession({ askIdentity: ASK, home, stores }))).toEqual(WORKER);
    writeFileSync(path, JSON.stringify({ ...WORKER, sessionId: "sess-edited-after-import" }));

    expect(unwrap(await currentGenerationWorkerSession({ askIdentity: ASK, home, stores }))).toEqual(WORKER);
  });

  it("finds every ask a session id is recorded against — the bot-turn hook's indexed lookup", async () => {
    const { home, stores } = freshWorld();
    unwrap(await stores.turnRecords.workerSessions.write({ home, identity: ASK, record: WORKER }));
    const other = { ...ASK, messageTs: "1789344999.000001" };
    unwrap(
      await stores.turnRecords.workerSessions.write({ home, identity: other, record: { ...WORKER, sessionId: "x" } }),
    );

    const found = unwrap(await stores.turnRecords.workerSessions.findBySessionId({ home, sessionId: "sess-abc" }));

    expect(found).toEqual([{ askKey: KEY, record: WORKER }]);
  });

  it("refuses a store outage as TURN_STORE_UNAVAILABLE and never reads the retired file", async () => {
    const { home, stores, fakes } = freshWorld();
    seedLegacyWorker({ home, text: JSON.stringify({ ...WORKER, sessionId: "only-on-disk" }) });
    fakes.workerSessions.failNext({ code: "storeUnavailable" });

    const read = await stores.turnRecords.workerSessions.read({ home, identity: ASK });

    expect(unwrapErr(read)).toEqual(
      TurnRecordErrors.storeUnavailable({
        doing: "be opened",
        reason: KEYED_FAKE_OUTAGE_REASON,
        register: "slack-worker-sessions",
      }),
    );
    expect(fakes.workerSessions.store.marker).toBeUndefined();
  });

  it("answers a write over a moved record with TURN_RECORD_REVISION_CONFLICT, once, with no retry", async () => {
    const { home, stores, fakes } = freshWorld();
    unwrap(await stores.turnRecords.workerSessions.write({ home, identity: ASK, record: WORKER }));
    const writesBefore = fakes.workerSessions.store.writes;
    fakes.workerSessions.failNext({ code: "revisionConflict" });

    const written = await stores.turnRecords.workerSessions.write({
      home,
      identity: ASK,
      record: { ...WORKER, sessionId: "sess-new" },
    });

    expect(unwrapErr(written)).toEqual(
      TurnRecordErrors.revisionConflict({ key: KEY, register: "slack-worker-sessions" }),
    );
    expect(fakes.workerSessions.store.writes).toBe(writesBefore + 1);
  });
});
