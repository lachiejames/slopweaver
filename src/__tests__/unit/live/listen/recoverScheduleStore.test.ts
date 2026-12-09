/**
 * The recovery sweep's cadence state in the store: never swept reads as no state, a malformed retired file refuses
 * rather than re-bootstrapping a full scan, a write is one compare-and-set that a conflict refuses once, and an outage
 * is the typed refusal that never reads the retired file.
 *
 * deleted-with-code: readRecoverySweepState, writeRecoverySweepState
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";
import type { RecoverySweepState } from "../../../../live/listen/recoverSchedule.js";
import {
  type RecoverySweepPort,
  recoverySweepDomainSeams,
  recoverySweepPortOver,
} from "../../../../live/listen/recoverScheduleStore.js";
import { RecoverySweepStateErrors } from "../../../../live/listen/recoveryErrors.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { singletonRegister } from "../../../../store/singletonRegister.js";
import {
  memorySingletonRegisterSeams,
  memorySingletonStore,
  unavailableSingletonRegisterSeams,
} from "../../../singletonRegisterFixture.js";

const STATE: RecoverySweepState = {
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

/** A throwaway home, removed after the test. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "recover-sweep-"));
  homes.push(home);
  return home;
}

/** The port over a fresh in-memory store. */
function memoryPort(): RecoverySweepPort {
  return recoverySweepPortOver({
    register: singletonRegister({
      seams: memorySingletonRegisterSeams({ ...recoverySweepDomainSeams(), store: memorySingletonStore() }),
    }),
  });
}

/** Write the retired cadence file under a home. */
function writeRetired({ home, text }: { home: string; text: string }): void {
  const path = stateHomePaths({ home }).live.slack.recoverySweepJson;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

describe("the recovery sweep port", () => {
  it("reads a home that never swept as no state and no revision", async () => {
    expect(unwrap(await memoryPort().read({ home: freshHome() }))).toEqual({ revision: undefined, state: undefined });
  });

  it("round-trips a written state, and the next write pins to the revision it read", async () => {
    const port = memoryPort();
    const home = freshHome();
    unwrap(await port.write({ expectedRevision: undefined, home, state: STATE }));
    const read = unwrap(await port.read({ home }));
    const later: RecoverySweepState = { ...STATE, nextDueAtIso: "2026-12-01T00:10:00.000Z" };
    unwrap(await port.write({ expectedRevision: read.revision, home, state: later }));

    expect(read).toEqual({ revision: 1, state: STATE });
    expect(unwrap(await port.read({ home }))).toEqual({ revision: 2, state: later });
  });

  it("refuses a write pinned to a revision a second sweep already moved, and does not retry it", async () => {
    const port = memoryPort();
    const home = freshHome();
    unwrap(await port.write({ expectedRevision: undefined, home, state: STATE }));
    unwrap(await port.write({ expectedRevision: 1, home, state: STATE }));

    const conflict = await port.write({ expectedRevision: 1, home, state: STATE });

    expect(unwrapErr(conflict)).toEqual(RecoverySweepStateErrors.revisionConflict({ expectedRevision: 1 }));
  });

  it("imports the retired cadence file once and ignores a later change to it", async () => {
    const home = freshHome();
    writeRetired({ home, text: JSON.stringify({ nextDueAtIso: "2026-12-01T00:05:00.000Z", version: 1 }) });
    const port = memoryPort();

    const first = unwrap(await port.read({ home }));
    writeRetired({ home, text: JSON.stringify({ nextDueAtIso: "2030-01-01T00:00:00.000Z", version: 1 }) });
    const second = unwrap(await port.read({ home }));

    expect(first.state).toEqual({ nextDueAtIso: "2026-12-01T00:05:00.000Z", version: 1 });
    expect(second.state).toEqual(first.state);
  });

  it("refuses a malformed retired file rather than re-bootstrapping a full scan", async () => {
    const home = freshHome();
    writeRetired({ home, text: "{not json" });

    expect(unwrapErr(await memoryPort().read({ home })).code).toBe("SWEEP_STATE_MALFORMED_JSON");
  });

  it("refuses an unreachable store, and never reads the retired file instead", async () => {
    const home = freshHome();
    writeRetired({ home, text: JSON.stringify({ nextDueAtIso: "2026-12-01T00:05:00.000Z", version: 1 }) });
    const port = recoverySweepPortOver({
      register: singletonRegister({ seams: unavailableSingletonRegisterSeams(recoverySweepDomainSeams()) }),
    });

    expect(unwrapErr(await port.read({ home })).code).toBe("SWEEP_STATE_STORE_UNAVAILABLE");
  });
});
