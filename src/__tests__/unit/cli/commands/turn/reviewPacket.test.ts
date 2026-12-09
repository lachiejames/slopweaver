/**
 * What a round inherits when there is nothing to inherit — the first round of an ask, read off a store with no
 * outgoing record in it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readOutgoingRound } from "../../../../../cli/commands/turn/reviewOpenAdmission.js";
import { inheritedRound } from "../../../../../cli/commands/turn/reviewPacket.js";
import { inMemoryTurnStores } from "../../../../turnStoresFake.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("inheritedRound", () => {
  it("is round 1 carrying nothing when no previous round left a record", async () => {
    const home = mkdtempSync(join(tmpdir(), "slopweaver-review-packet-"));
    dirs.push(home);
    const { turnRecords } = inMemoryTurnStores({ now: () => new Date("2026-10-01T00:00:00.000Z") }).stores;
    const outgoing = await readOutgoingRound({
      askIdentity: { channel: "C1", messageTs: "1785000000.000100", threadTs: "1785000000.000100" },
      home,
      turnRecords,
    });
    expect(inheritedRound({ outgoing })).toStrictEqual({
      carriedReads: [],
      carriedSettled: [],
      carriedUnresolved: [],
      previousOutcome: undefined,
      previousSettledLiveCount: 0,
      reviewStartedAt: undefined,
      round: 1,
      settledDigest: undefined,
    });
  });
});
