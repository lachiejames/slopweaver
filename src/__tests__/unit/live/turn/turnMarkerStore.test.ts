/**
 * The durable turn marker as a `slack-turn-markers` store row: its round-trip, its one-time import, its outage and
 * conflict refusals, and its generation-binding — the whole point of this module is that a marker from a PRIOR
 * dispatch generation is never read as proof for a new one.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  type DurableTurnMarker,
  readCurrentGenerationTurnMarker,
  writeTurnMarker,
} from "../../../../live/turn/turnMarkerStore.js";
import { TurnRecordErrors } from "../../../../live/turn/turnRecordErrors.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { dispatchCurrentGeneration, freshTurnWorld, SEEDED_RECORD as RECORD } from "./dispatchGenerationSeed.js";

// Every fixture directory this file has minted, so `afterEach` can remove them.
const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const READY_MARKER: DurableTurnMarker = {
  answerPath: "/tmp/answer.json",
  dispatchId: RECORD.dispatchId,
  kind: "ready",
  leaseExpiresAt: RECORD.leaseExpiresAt,
};

/** A fresh world, registered for cleanup. */
function world(): ReturnType<typeof freshTurnWorld> {
  const fresh = freshTurnWorld({ prefix: "slopweaver-turn-marker-" });
  fixtureDirs.push(fresh.home);
  return fresh;
}

/** Write a retired `live/slack/turn-markers/<askKey>.json` file holding `text`. */
function seedLegacyMarker({ home, text }: { home: string; text: string }): string {
  const dir = join(home, "live", "slack", "turn-markers");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "C1-1785000000.000100.json");
  writeFileSync(path, text);
  return path;
}

describe("writeTurnMarker / readCurrentGenerationTurnMarker", () => {
  it("round-trips a ready marker for the current generation", async () => {
    const { home, stores } = world();
    await dispatchCurrentGeneration({ home, stores });

    unwrap(await writeTurnMarker({ askIdentity: RECORD, home, marker: READY_MARKER, turnRecords: stores.turnRecords }));

    expect(unwrap(await readCurrentGenerationTurnMarker({ askIdentity: RECORD, home, stores }))).toEqual(READY_MARKER);
  });

  it("round-trips a failed marker for the current generation", async () => {
    const { home, stores } = world();
    await dispatchCurrentGeneration({ home, stores });
    const failed: DurableTurnMarker = {
      dispatchId: RECORD.dispatchId,
      kind: "failed",
      leaseExpiresAt: RECORD.leaseExpiresAt,
      reason: "the answer did not validate",
    };

    unwrap(await writeTurnMarker({ askIdentity: RECORD, home, marker: failed, turnRecords: stores.turnRecords }));

    expect(unwrap(await readCurrentGenerationTurnMarker({ askIdentity: RECORD, home, stores }))).toEqual(failed);
  });

  it("reads undefined for a marker left over from a PRIOR dispatch generation", async () => {
    const { home, stores } = world();
    await dispatchCurrentGeneration({ home, stores });
    // Written by an EARLIER attempt, whose lease does not match the current generation's own.
    const prior = { ...READY_MARKER, leaseExpiresAt: "2020-01-01T00:00:00.000Z" };
    unwrap(await writeTurnMarker({ askIdentity: RECORD, home, marker: prior, turnRecords: stores.turnRecords }));

    expect(unwrap(await readCurrentGenerationTurnMarker({ askIdentity: RECORD, home, stores }))).toBeUndefined();
  });

  it("reads undefined when the ask was never dispatched at all", async () => {
    const { home, stores } = world();

    unwrap(await writeTurnMarker({ askIdentity: RECORD, home, marker: READY_MARKER, turnRecords: stores.turnRecords }));

    expect(unwrap(await readCurrentGenerationTurnMarker({ askIdentity: RECORD, home, stores }))).toBeUndefined();
  });

  it("reads undefined for an ask with no marker at all", async () => {
    const { home, stores } = world();
    await dispatchCurrentGeneration({ home, stores });

    expect(unwrap(await readCurrentGenerationTurnMarker({ askIdentity: RECORD, home, stores }))).toBeUndefined();
  });

  it("reads an imported marker that was not JSON as undefined rather than refusing", async () => {
    const { home, stores } = world();
    seedLegacyMarker({ home, text: "not json" });
    await dispatchCurrentGeneration({ home, stores });

    expect(unwrap(await readCurrentGenerationTurnMarker({ askIdentity: RECORD, home, stores }))).toBeUndefined();
  });

  it("reads an imported marker that fails validation as undefined", async () => {
    const { home, stores } = world();
    seedLegacyMarker({ home, text: JSON.stringify({ kind: "ready" }) });
    await dispatchCurrentGeneration({ home, stores });

    expect(unwrap(await readCurrentGenerationTurnMarker({ askIdentity: RECORD, home, stores }))).toBeUndefined();
  });

  it("imports the retired marker once, and a later edit to that file is never read", async () => {
    const { home, stores } = world();
    const path = seedLegacyMarker({ home, text: JSON.stringify(READY_MARKER) });
    await dispatchCurrentGeneration({ home, stores });

    expect(unwrap(await readCurrentGenerationTurnMarker({ askIdentity: RECORD, home, stores }))).toEqual(READY_MARKER);
    writeFileSync(path, JSON.stringify({ ...READY_MARKER, answerPath: "/tmp/edited-after-import.json" }));

    expect(unwrap(await readCurrentGenerationTurnMarker({ askIdentity: RECORD, home, stores }))).toEqual(READY_MARKER);
  });

  it("refuses a store outage as TURN_STORE_UNAVAILABLE and never reads the retired file", async () => {
    const { home, stores, fakes } = world();
    seedLegacyMarker({ home, text: JSON.stringify({ ...READY_MARKER, answerPath: "/tmp/only-on-disk.json" }) });
    fakes.markers.failNext({ code: "storeUnavailable" });

    const read = await readCurrentGenerationTurnMarker({ askIdentity: RECORD, home, stores });

    expect(unwrapErr(read)).toEqual(
      TurnRecordErrors.storeUnavailable({
        doing: "be opened",
        reason: KEYED_FAKE_OUTAGE_REASON,
        register: "slack-turn-markers",
      }),
    );
    expect(fakes.markers.store.marker).toBeUndefined();
  });

  it("answers a write over a moved marker with TURN_RECORD_REVISION_CONFLICT, once, with no retry", async () => {
    const { home, stores, fakes } = world();
    unwrap(await writeTurnMarker({ askIdentity: RECORD, home, marker: READY_MARKER, turnRecords: stores.turnRecords }));
    const writesBefore = fakes.markers.store.writes;
    fakes.markers.failNext({ code: "revisionConflict" });

    const written = await writeTurnMarker({
      askIdentity: RECORD,
      home,
      marker: { ...READY_MARKER, answerPath: "/tmp/answer-2.json" },
      turnRecords: stores.turnRecords,
    });

    expect(unwrapErr(written)).toEqual(
      TurnRecordErrors.revisionConflict({ key: "C1-1785000000.000100", register: "slack-turn-markers" }),
    );
    expect(fakes.markers.store.writes).toBe(writesBefore + 1);
  });

  it("overwrites its own marker when the same ask completes again", async () => {
    const { home, stores } = world();
    await dispatchCurrentGeneration({ home, stores });
    unwrap(await writeTurnMarker({ askIdentity: RECORD, home, marker: READY_MARKER, turnRecords: stores.turnRecords }));
    const relaunched: DurableTurnMarker = { ...READY_MARKER, answerPath: "/tmp/answer-2.json" };

    unwrap(await writeTurnMarker({ askIdentity: RECORD, home, marker: relaunched, turnRecords: stores.turnRecords }));

    expect(unwrap(await readCurrentGenerationTurnMarker({ askIdentity: RECORD, home, stores }))).toEqual(relaunched);
  });
});
