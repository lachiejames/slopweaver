/**
 * A real temp home holding a dispatched, announced bot turn — the ask-ledger events, the dispatch record and the
 * worker-session record `admit/botTurnAsk.ts` reads. Written two ways:
 *
 * - {@link dispatchAskInto} through the live path's own ports, into turn stores a unit test hands it
 *   (`src/__tests__/turnStoresFake.ts`), the shape `answerFirstGate.test.ts` uses;
 * - {@link dispatchAsk} as the RETIRED `live/slack/` files, for a subprocess test whose spawned hook imports them once
 *   into the store it is pointed at.
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { unwrap } from "../../../lib/result.js";
import { askLifecycleEventLine } from "../../../live/ask/lifecycle.js";
import type { AppendableAskLifecycleEvent } from "../../../live/ask/lifecycleEvents.js";
import type { FreshDispatchRecord } from "../../../live/turn/dispatch.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import type { WorkerSessionRecord } from "../../../live/turn/workerSessionStore.js";
import { stateHomePaths } from "../../../stateHome.js";

/** The owner's Slack user id in every fixture profile. */
export const OWNER = "U0SYNOWNER0001";

/** A colleague who tags the bot about a failed deploy — the worked case in the ruling. */
export const ENGINEER = "U0SYNENGINEER1";

/** The visible worker session holding the dispatched turn. */
export const WORKER_SESSION = "a0000036-0000-4000-8000-000000000039";

const LEASE = "2026-10-13T04:39:36.000Z";

/**
 * Mint a temp home, registering it for removal.
 *
 * @param dirs the caller's cleanup list, emptied in its own `afterEach`
 * @param ownerUserId the profile's `slackBot.ownerUserId`, or `null` to write a profile naming no owner
 * @returns the home path
 */
export function freshHome({ dirs, ownerUserId }: { dirs: string[]; ownerUserId: string | null }): string {
  const home = mkdtempSync(join(tmpdir(), "bot-live-write-"));
  dirs.push(home);
  const slackBot = ownerUserId === null ? {} : { slackBot: { ownerUserId, selfUserIds: [] } };
  writeFileSync(
    stateHomePaths({ home }).profileJson,
    JSON.stringify({ displayName: "", gitNamespace: "", id: "me", schemaVersion: 1, sources: [], ...slackBot }),
  );
  return home;
}

/**
 * Remove every home the cleanup list holds.
 *
 * @param dirs the cleanup list, emptied
 */
export function removeHomes({ dirs }: { dirs: string[] }): void {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
}

const dispatchRecord = ({ messageTs }: { messageTs: string }): FreshDispatchRecord => ({
  askPermalink: `https://example.slack.com/archives/C0SYNDEPLOYS01/p${messageTs.replace(".", "")}`,
  briefPath: "/tmp/brief.json",
  channel: "C0SYNDEPLOYS01",
  decision: {
    confidence: "high",
    needs: [],
    rationale: "a live investigation is needed",
    response: "respond",
    schemaVersion: 1,
    tier: "fresh-visible-session",
    truthMode: "none",
  },
  dispatchId: `d-${messageTs}`,
  execution: { mode: "continuous-drain", supervisorHost: "claude-code" },
  leaseExpiresAt: LEASE,
  messageTs,
  schemaVersion: 4,
  session: {
    cwd: "/tmp/checkout",
    endpointHandle: "surface:1",
    endpointId: "s-1",
    handle: "workspace:1",
    harness: "cmux",
    host: "claude-code",
    sessionId: "w-1",
    sessionName: "ask-worker",
  },
  threadTs: messageTs,
});

/** The captured and dispatched events, the dispatch record and the worker row of one fixture ask. */
function fixtureAsk({
  asker,
  messageTs,
  announcedAs,
}: {
  asker: string;
  messageTs: string;
  announcedAs: string | undefined;
}): {
  readonly ask: { readonly channel: string; readonly messageTs: string; readonly threadTs: string };
  readonly events: readonly AppendableAskLifecycleEvent[];
  readonly record: FreshDispatchRecord;
  readonly worker: WorkerSessionRecord | undefined;
} {
  const ask = { channel: "C0SYNDEPLOYS01", messageTs, threadTs: messageTs };
  const record = dispatchRecord({ messageTs });
  const events: AppendableAskLifecycleEvent[] = [
    { ...ask, kind: "captured", surface: "channel", tsIso: "2026-10-13T02:38:28.000Z", userId: asker },
    {
      ...ask,
      decision: record.decision,
      kind: "dispatched",
      leaseExpiresAt: LEASE,
      tier: "fresh-visible-session",
      tsIso: "2026-10-13T02:39:36.000Z",
    },
  ];
  const worker =
    announcedAs === undefined
      ? undefined
      : {
          cwd: "/tmp/checkout",
          host: "claude-code" as const,
          leaseExpiresAt: LEASE,
          recordedAtIso: "2026-10-13T02:40:00.000Z",
          sessionId: announcedAs,
        };
  return { ask, events, record, worker };
}

/**
 * Capture and dispatch one ask, and optionally announce its worker, through the live path's own ports.
 *
 * @param stores the turn stores the test hands its subject
 * @param home the fixture home
 * @param asker the Slack user who tagged the bot
 * @param messageTs the ask's own message ts, which keys it
 * @param announcedAs the worker session `turn resume` recorded, or `undefined` for a worker that never ran it
 */
export async function dispatchAskInto({
  stores,
  home,
  asker,
  messageTs,
  announcedAs,
}: {
  stores: TurnStores;
  home: string;
  asker: string;
  messageTs: string;
  announcedAs: string | undefined;
}): Promise<void> {
  const { ask, events, record, worker } = fixtureAsk({ announcedAs, asker, messageTs });
  for (const event of events) {
    unwrap(await stores.askLedgers.asks.append({ event, home }));
  }
  unwrap(await stores.turnRecords.dispatches.write({ home, record }));
  if (worker !== undefined) {
    unwrap(await stores.turnRecords.workerSessions.write({ home, identity: ask, record: worker }));
  }
}

/**
 * Capture and dispatch one ask, and optionally announce its worker, as the RETIRED `live/slack/` files — what a
 * spawned hook pointed at a fresh store imports once.
 *
 * @param home the fixture home
 * @param asker the Slack user who tagged the bot
 * @param messageTs the ask's own message ts, which keys it
 * @param announcedAs the worker session `turn resume` recorded, or `undefined` for a worker that never ran it
 */
export function dispatchAsk({
  home,
  asker,
  messageTs,
  announcedAs,
}: {
  home: string;
  asker: string;
  messageTs: string;
  announcedAs: string | undefined;
}): void {
  const { events, record, worker } = fixtureAsk({ announcedAs, asker, messageTs });
  const slack = stateHomePaths({ home }).live.slack;
  const key = `C0SYNDEPLOYS01-${messageTs}`;
  mkdirSync(slack.dispatches, { recursive: true });
  appendFileSync(slack.asksJsonl, events.map((event) => `${askLifecycleEventLine({ event })}\n`).join(""));
  writeFileSync(join(slack.dispatches, `${key}.json`), `${JSON.stringify(record, null, 2)}\n`);
  if (worker !== undefined) {
    mkdirSync(slack.workerSessions, { recursive: true });
    writeFileSync(join(slack.workerSessions, `${key}.json`), `${JSON.stringify(worker, null, 2)}\n`);
  }
}
