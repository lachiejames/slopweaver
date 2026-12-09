/**
 * One fresh-visible-session dispatch generation, seeded through the REAL ports into in-memory turn stores — the
 * shared setup every generation-bound reader's test (the marker, the worker session) needs: the ask captured and
 * dispatched in the ask ledger, and its dispatch record written.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { unwrap } from "../../../../lib/result.js";
import { appendAskLifecycleEvent, ensureCapturedAskLifecycle } from "../../../../live/ask/store.js";
import type { FreshDispatchRecord } from "../../../../live/turn/dispatch.js";
import type { TurnStores } from "../../../../live/turn/ports.js";
import { inMemoryTurnStores } from "../../../turnStoresFake.js";

/** The clock every seeded row is stamped with. */
const SEED_NOW = new Date("2026-08-12T01:00:00.000Z");

/** The dispatch record of the seeded generation. */
export const SEEDED_RECORD: FreshDispatchRecord = {
  askPermalink: "https://example.slack.com/archives/C1/p1785000000000100",
  briefPath: "/tmp/brief.json",
  channel: "C1",
  decision: {
    confidence: "high",
    needs: [],
    rationale: "a live investigation is needed",
    response: "respond",
    truthMode: "none",
    schemaVersion: 1,
    tier: "fresh-visible-session",
  },
  dispatchId: "dispatch-1",
  execution: { mode: "continuous-drain", supervisorHost: "claude-code" },
  leaseExpiresAt: "2026-08-12T02:00:00.000Z",
  messageTs: "1785000000.000100",
  schemaVersion: 4,
  session: {
    endpointHandle: "surface:1",
    endpointId: "id-surface:1",
    handle: "workspace:1",
    harness: "cmux",
    host: "claude-code",
    sessionId: "id-workspace:1",
  },
  threadTs: "1785000000.000100",
};

/**
 * A fresh throwaway home and fresh in-memory turn stores over it. The caller removes `home`.
 *
 * @param prefix the temp directory's name prefix
 * @returns the home, the stores and the fakes under them
 */
export function freshTurnWorld({
  prefix,
}: {
  prefix: string;
}): { home: string } & ReturnType<typeof inMemoryTurnStores> {
  return { home: mkdtempSync(join(tmpdir(), prefix)), ...inMemoryTurnStores({ now: () => SEED_NOW }) };
}

/**
 * Capture and dispatch {@link SEEDED_RECORD}'s ask in the ask ledger and write its dispatch record — the CURRENT
 * generation.
 *
 * @param home the throwaway home
 * @param stores the in-memory stores
 */
export async function dispatchCurrentGeneration({ home, stores }: { home: string; stores: TurnStores }): Promise<void> {
  const asks = stores.askLedgers.asks;
  unwrap(
    await ensureCapturedAskLifecycle({ askIdentity: SEEDED_RECORD, asks, home, surface: "channel", userId: "U1" }),
  );
  unwrap(
    await appendAskLifecycleEvent({
      asks,
      event: { ...SEEDED_RECORD, kind: "dispatched", tier: "fresh-visible-session", tsIso: "2026-08-12T00:00:00.000Z" },
      home,
    }),
  );
  unwrap(await stores.turnRecords.dispatches.write({ home, record: SEEDED_RECORD }));
}
