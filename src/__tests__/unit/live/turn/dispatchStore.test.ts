/**
 * The fresh-visible-session dispatch record as a `slack-dispatches` store row: the port over the in-memory fake
 * (the REAL keyed-register orchestration over a `Map`), the one-time import of the retired
 * `live/slack/dispatches/<askKey>.json`, the outage refusal, the compare-and-set conflict, and the generation binding
 * every reader goes through.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { AskLedgerErrors } from "../../../../live/ask/errors.js";
import { appendAskLifecycleEvent, ensureCapturedAskLifecycle } from "../../../../live/ask/store.js";
import type { FreshDispatchRecord } from "../../../../live/turn/dispatch.js";
import {
  currentGenerationDispatchRecord,
  noDispatchRecordReason,
  readDispatchRecord,
} from "../../../../live/turn/dispatchStore.js";
import type { TurnStores } from "../../../../live/turn/ports.js";
import { TurnRecordErrors } from "../../../../live/turn/turnRecordErrors.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../ledgerFake.js";
import { inMemoryTurnStores } from "../../../turnStoresFake.js";

// Every fixture directory this file has minted, so `afterEach` can remove them.
const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const NOW = new Date("2026-08-12T01:00:00.000Z");

const RECORD: FreshDispatchRecord = {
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

/** A fresh throwaway home and fresh in-memory stores over it. */
function freshWorld(): { home: string } & ReturnType<typeof inMemoryTurnStores> {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-dispatch-"));
  fixtureDirs.push(home);
  return { home, ...inMemoryTurnStores({ now: () => NOW }) };
}

/** Write a retired `live/slack/dispatches/<askKey>.json` file holding `value`. */
function seedLegacyRecord({ home, value }: { home: string; value: unknown }): string {
  const dir = join(home, "live", "slack", "dispatches");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "C1-1785000000.000100.json");
  writeFileSync(path, JSON.stringify(value));
  return path;
}

describe("the dispatch port", () => {
  it("round-trips a record", async () => {
    const { home, stores } = freshWorld();

    unwrap(await stores.turnRecords.dispatches.write({ home, record: RECORD }));

    expect(unwrap(await readDispatchRecord({ askIdentity: RECORD, home, turnRecords: stores.turnRecords }))).toEqual(
      RECORD,
    );
  });

  it("overwrites its own record when the same ask is re-dispatched", async () => {
    const { home, stores } = freshWorld();
    const relaunched: FreshDispatchRecord = { ...RECORD, dispatchId: "dispatch-2" };

    unwrap(await stores.turnRecords.dispatches.write({ home, record: RECORD }));
    unwrap(await stores.turnRecords.dispatches.write({ home, record: relaunched }));

    expect(unwrap(await readDispatchRecord({ askIdentity: RECORD, home, turnRecords: stores.turnRecords }))).toEqual(
      relaunched,
    );
  });

  it("reads undefined for an ask that was never dispatched", async () => {
    const { home, stores } = freshWorld();

    expect(
      unwrap(await readDispatchRecord({ askIdentity: RECORD, home, turnRecords: stores.turnRecords })),
    ).toBeUndefined();
  });

  it("imports the retired file once, and a later edit to that file is never read", async () => {
    const { home, stores } = freshWorld();
    const path = seedLegacyRecord({ home, value: RECORD });

    expect(unwrap(await readDispatchRecord({ askIdentity: RECORD, home, turnRecords: stores.turnRecords }))).toEqual(
      RECORD,
    );
    writeFileSync(path, JSON.stringify({ ...RECORD, dispatchId: "edited-after-import" }));

    const after = unwrap(await readDispatchRecord({ askIdentity: RECORD, home, turnRecords: stores.turnRecords }));
    expect(after!.dispatchId).toBe("dispatch-1");
  });

  it("refuses a store outage as TURN_STORE_UNAVAILABLE and never reads the retired file", async () => {
    const { home, stores, fakes } = freshWorld();
    seedLegacyRecord({ home, value: { ...RECORD, dispatchId: "only-on-disk" } });
    fakes.dispatches.failNext({ code: "storeUnavailable" });

    const read = await readDispatchRecord({ askIdentity: RECORD, home, turnRecords: stores.turnRecords });

    expect(unwrapErr(read)).toEqual(
      TurnRecordErrors.storeUnavailable({
        doing: "be opened",
        reason: KEYED_FAKE_OUTAGE_REASON,
        register: "slack-dispatches",
      }),
    );
    expect(fakes.dispatches.store.marker).toBeUndefined();
  });

  it("answers a write that met a moved row with TURN_RECORD_REVISION_CONFLICT, and does not retry it", async () => {
    const { home, stores, fakes } = freshWorld();
    unwrap(await stores.turnRecords.dispatches.write({ home, record: RECORD }));
    const writesBefore = fakes.dispatches.store.writes;
    fakes.dispatches.failNext({ code: "revisionConflict" });

    const written = await stores.turnRecords.dispatches.write({
      home,
      record: { ...RECORD, dispatchId: "dispatch-2" },
    });

    expect(unwrapErr(written)).toEqual(
      TurnRecordErrors.revisionConflict({ key: "C1-1785000000.000100", register: "slack-dispatches" }),
    );
    expect(fakes.dispatches.store.writes).toBe(writesBefore + 1);
  });

  it("reads a record that fails validation as undefined, and as no current record", async () => {
    const { home, stores } = freshWorld();
    seedLegacyRecord({
      home,
      value: {
        ...RECORD,
        session: {
          endpointHandle: "",
          endpointId: "id-",
          handle: "",
          harness: "cmux",
          host: "claude-code",
          sessionId: "id-",
        },
      },
    });

    expect(
      unwrap(await readDispatchRecord({ askIdentity: RECORD, home, turnRecords: stores.turnRecords })),
    ).toBeUndefined();
    expect(unwrap(await noDispatchRecordReason({ askIdentity: RECORD, home, turnRecords: stores.turnRecords }))).toBe(
      "no dispatch record found",
    );
  });

  it("names the stale V1 schema version a record this build no longer parses carries", async () => {
    const { home, stores } = freshWorld();
    const v1Shape: Record<string, unknown> = { ...RECORD, schemaVersion: 1 };
    delete v1Shape["askPermalink"];
    seedLegacyRecord({ home, value: v1Shape });

    expect(unwrap(await noDispatchRecordReason({ askIdentity: RECORD, home, turnRecords: stores.turnRecords }))).toBe(
      "dispatch record is schema v1, which this build no longer understands — re-dispatch this ask",
    );
    expect(
      unwrap(await readDispatchRecord({ askIdentity: RECORD, home, turnRecords: stores.turnRecords })),
    ).toBeUndefined();
  });

  it("reads a V3 record standing from before a harness was recorded as the cmux arm", async () => {
    const { home, stores } = freshWorld();
    seedLegacyRecord({
      home,
      value: {
        ...RECORD,
        schemaVersion: 3,
        session: {
          host: "claude-code",
          surfaceId: "id-surface:1",
          surfaceRef: "surface:1",
          workspaceId: "id-workspace:1",
          workspaceRef: "workspace:1",
        },
      },
    });

    expect(unwrap(await readDispatchRecord({ askIdentity: RECORD, home, turnRecords: stores.turnRecords }))).toEqual(
      RECORD,
    );
  });
});

describe("currentGenerationDispatchRecord", () => {
  /** Capture + dispatch this ask in the ask ledger, matching RECORD's own lease and decision by default. */
  async function dispatchLifecycle({
    home,
    stores,
    decision = RECORD.decision,
    leaseExpiresAt = RECORD.leaseExpiresAt,
  }: {
    home: string;
    stores: TurnStores;
    decision?: FreshDispatchRecord["decision"];
    leaseExpiresAt?: string;
  }): Promise<void> {
    const asks = stores.askLedgers.asks;
    unwrap(await ensureCapturedAskLifecycle({ askIdentity: RECORD, asks, home, surface: "channel", userId: "U1" }));
    unwrap(
      await appendAskLifecycleEvent({
        asks,
        event: {
          ...RECORD,
          decision,
          kind: "dispatched",
          leaseExpiresAt,
          tier: "fresh-visible-session",
          tsIso: "2026-08-12T00:00:00.000Z",
        },
        home,
      }),
    );
  }

  it("returns the record when its lease AND decision both match the log's current dispatched event", async () => {
    const { home, stores } = freshWorld();
    await dispatchLifecycle({ home, stores });
    unwrap(await stores.turnRecords.dispatches.write({ home, record: RECORD }));

    expect(unwrap(await currentGenerationDispatchRecord({ askIdentity: RECORD, home, stores }))).toEqual(RECORD);
  });

  it("refuses a record whose decision drifted from the log's own decision, even with a matching lease", async () => {
    const { home, stores } = freshWorld();
    await dispatchLifecycle({ home, stores });
    const editedRecord: FreshDispatchRecord = {
      ...RECORD,
      decision: {
        ...RECORD.decision,
        needs: [{ capabilityId: "fleet-status", reason: "n/a", requirement: "required" }],
      },
    };
    unwrap(await stores.turnRecords.dispatches.write({ home, record: editedRecord }));

    expect(unwrap(await currentGenerationDispatchRecord({ askIdentity: RECORD, home, stores }))).toBeUndefined();
  });

  it("refuses a current record when the log's dispatch predates truthMode, even with a matching lease", async () => {
    const { home, stores } = freshWorld();
    const { truthMode: _absentBefore436, ...preTruthModeDecision } = RECORD.decision;
    // @ts-expect-error — a fresh append must carry truthMode, so an August-shaped row is written past the compiler.
    await dispatchLifecycle({ decision: preTruthModeDecision, home, stores });
    unwrap(await stores.turnRecords.dispatches.write({ home, record: RECORD }));

    expect(unwrap(await currentGenerationDispatchRecord({ askIdentity: RECORD, home, stores }))).toBeUndefined();
  });

  it("refuses a record whose lease belongs to a PRIOR generation, even with a matching decision", async () => {
    const { home, stores } = freshWorld();
    await dispatchLifecycle({ home, leaseExpiresAt: "2099-01-01T00:00:00.000Z", stores });
    unwrap(await stores.turnRecords.dispatches.write({ home, record: RECORD }));

    expect(unwrap(await currentGenerationDispatchRecord({ askIdentity: RECORD, home, stores }))).toBeUndefined();
  });

  it("returns undefined when the ask was never dispatched at all", async () => {
    const { home, stores } = freshWorld();
    unwrap(await stores.turnRecords.dispatches.write({ home, record: RECORD }));

    expect(unwrap(await currentGenerationDispatchRecord({ askIdentity: RECORD, home, stores }))).toBeUndefined();
  });

  it("refuses an ask-ledger outage rather than reading it as no dispatch", async () => {
    const { home, stores, fakes } = freshWorld();
    unwrap(await stores.turnRecords.dispatches.write({ home, record: RECORD }));
    fakes.asks.failNext({ code: "storeUnavailable" });

    const current = await currentGenerationDispatchRecord({ askIdentity: RECORD, home, stores });

    expect(unwrapErr(current)).toEqual(
      AskLedgerErrors.storeUnavailable({ doing: "be opened", ledger: "slack-asks", reason: LEDGER_FAKE_OUTAGE_REASON }),
    );
  });
});
