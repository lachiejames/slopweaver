/**
 * The listener's two retired single-file records, read once for their registers' imports — the witnessed-thread
 * snapshot and the recovery sweep's cadence — and the pure decoder the snapshot's stored row and retired file share.
 * Every case writes under its own `mkdtempSync` home.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";
import type { RecoverySweepState } from "../../../../live/listen/recoverSchedule.js";
import { readRetiredRecoverySweep } from "../../../../live/listen/recoverSweepHomeImport.js";
import { RecoverySweepStateErrors } from "../../../../live/listen/recoveryErrors.js";
import { WitnessStateErrors } from "../../../../live/listen/witnessErrors.js";
import type { WitnessState } from "../../../../live/listen/witnessState.js";
import { decodeWitnessState, parseWitnessState } from "../../../../live/listen/witnessStateDecode.js";
import { readRetiredWitnessState } from "../../../../live/listen/witnessStateHomeImport.js";
import { stateHomePaths } from "../../../../stateHome.js";

const SNAPSHOT: WitnessState = {
  threads: {
    "C1-1790000000.000100": {
      channel: "C1",
      dayCounts: { "2026-12-01": 2 },
      lastObservedTs: "1790000000.000300",
      threadTs: "1790000000.000100",
      witnessUserId: "U0SYN000001",
    },
  },
  version: 1,
};

const SWEEP: RecoverySweepState = {
  completedThroughTs: "1790000000.000100",
  nextDueAtIso: "2026-12-01T00:05:00.000Z",
  threadCheckpoints: {},
  version: 2,
};

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A throwaway home, removed after the case. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "listen-retired-"));
  homes.push(home);
  return home;
}

/** Write `text` at a retired path, creating its directory. */
function retired({ path, text }: { path: string; text: string }): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
}

describe("the witnessed-thread snapshot's decoder", () => {
  it("decodes a snapshot whole", () => {
    expect(unwrap(decodeWitnessState({ source: "store", value: SNAPSHOT }))).toEqual(SNAPSHOT);
  });

  it("refuses a thread that watches nothing, naming the rule", () => {
    const thread = { channel: "C1", dayCounts: {}, lastObservedTs: "1", threadTs: "1" };
    const refused = unwrapErr(decodeWitnessState({ source: "store", value: { threads: { t: thread }, version: 1 } }));
    expect(refused.code).toBe("WITNESS_STATE_MALFORMED");
    expect(refused.message).toContain("names a peer bot (witnessUserId) or this bot's own tag (ownTaggedTs)");
  });

  it("refuses bytes that are not JSON as malformed, never as an empty snapshot", () => {
    expect(unwrapErr(parseWitnessState({ path: "p", text: "{torn" }))).toEqual(
      WitnessStateErrors.malformed({ path: "p", why: "not JSON" }),
    );
  });
});

describe("readRetiredWitnessState", () => {
  it("reads a home that never witnessed a thread as no snapshot", () => {
    expect(unwrap(readRetiredWitnessState({ home: freshHome() }))).toBe(undefined);
  });

  it("reads the retired snapshot whole", () => {
    const home = freshHome();
    retired({ path: stateHomePaths({ home }).live.slack.witnessStateJson, text: JSON.stringify(SNAPSHOT) });
    expect(unwrap(readRetiredWitnessState({ home }))).toEqual(SNAPSHOT);
  });

  it("refuses a path it cannot read as a file, rather than forgetting every witnessed thread", () => {
    const home = freshHome();
    mkdirSync(stateHomePaths({ home }).live.slack.witnessStateJson, { recursive: true });
    expect(unwrapErr(readRetiredWitnessState({ home })).code).toBe("WITNESS_STATE_UNREADABLE");
  });
});

describe("readRetiredRecoverySweep", () => {
  it("reads a home that never swept as no state", () => {
    expect(unwrap(readRetiredRecoverySweep({ home: freshHome() }))).toBe(undefined);
  });

  it("reads the retired cadence whole", () => {
    const home = freshHome();
    retired({ path: stateHomePaths({ home }).live.slack.recoverySweepJson, text: JSON.stringify(SWEEP) });
    expect(unwrap(readRetiredRecoverySweep({ home }))).toEqual(SWEEP);
  });

  it("refuses a corrupt file rather than re-bootstrapping a full scan", () => {
    const home = freshHome();
    const path = stateHomePaths({ home }).live.slack.recoverySweepJson;
    retired({ path, text: "{torn" });
    expect(unwrapErr(readRetiredRecoverySweep({ home }))).toEqual(RecoverySweepStateErrors.malformedJson({ path }));
  });
});
