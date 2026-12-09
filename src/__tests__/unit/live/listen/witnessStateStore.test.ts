/**
 * The witnessed-thread snapshot in the store: no row reads as empty, corrupt refuses, a save round-trips by
 * compare-and-set, a conflict refuses once, and the gate answers only after its snapshot saved.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { err, ok, unwrap, unwrapErr } from "#lib/result.js";
import { WitnessStateErrors } from "../../../../live/listen/witnessErrors.js";
import { emptyWitnessState, type WitnessState } from "../../../../live/listen/witnessState.js";
import {
  openWitnessGate,
  parseWitnessState,
  type WitnessStatePort,
  witnessGateOver,
  witnessStateDomainSeams,
  witnessStatePortOver,
} from "../../../../live/listen/witnessStateStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { singletonRegister } from "../../../../store/singletonRegister.js";
import {
  type MemorySingletonStore,
  memorySingletonRegisterSeams,
  memorySingletonStore,
  unavailableSingletonRegisterSeams,
} from "../../../singletonRegisterFixture.js";

const ROOT = "1790000000.000100";
const ROOT_MS = 1_790_000_000_000;
const TAGGED = { activatesFor: "U0PEER", channel: "C0OPS", messageTs: ROOT, tagsSelf: false, threadTs: ROOT };

/** A snapshot holding one thread row, as JSON text. */
function snapshotText({ row }: { row: Record<string, unknown> }): string {
  return JSON.stringify({
    threads: { k: { channel: "C", dayCounts: { "2026-09-21": 1 }, lastObservedTs: ROOT, threadTs: ROOT, ...row } },
    version: 1,
  });
}

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A throwaway home, removed after the test. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "witness-state-"));
  homes.push(home);
  return home;
}

/** The port over an in-memory store, so a test can share the store between two ports. */
function memoryPort({ store = memorySingletonStore() }: { store?: MemorySingletonStore } = {}): WitnessStatePort {
  return witnessStatePortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...witnessStateDomainSeams(), store }) }),
  });
}

/** The port over a store that cannot be opened. */
function unavailablePort(): WitnessStatePort {
  return witnessStatePortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(witnessStateDomainSeams()) }),
  });
}

/** Write the retired snapshot under a home, as an install from before the move had it. */
function writeRetiredSnapshot({ home, text }: { home: string; text: string }): void {
  const path = stateHomePaths({ home }).live.slack.witnessStateJson;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

describe("the witness state port", () => {
  it("reads no row as witnessing nothing, with no revision", async () => {
    const read = unwrap(await memoryPort().read({ home: freshHome() }));

    expect(read).toEqual({ revision: undefined, state: undefined });
  });

  it("round-trips a saved snapshot and hands back the revision the next save pins to", async () => {
    const port = memoryPort();
    const home = freshHome();
    const state: WitnessState = {
      threads: {
        [`C0OPS:${ROOT}`]: {
          channel: "C0OPS",
          dayCounts: { "2026-09-20": 40, "2026-09-21": 3 },
          lastObservedTs: ROOT,
          threadTs: ROOT,
          witnessUserId: "U0PEER",
        },
      },
      version: 1,
    };
    const first = unwrap(await port.save({ expectedRevision: undefined, home, state }));
    const second = unwrap(await port.save({ expectedRevision: first.revision, home, state }));

    expect(second.revision).toBe(first.revision + 1);
    expect(unwrap(await port.read({ home }))).toEqual({ revision: second.revision, state });
  });

  it("refuses a save pinned to a revision another listener already moved, and does not retry it", async () => {
    const port = memoryPort();
    const home = freshHome();
    const first = unwrap(await port.save({ expectedRevision: undefined, home, state: emptyWitnessState() }));
    unwrap(await port.save({ expectedRevision: first.revision, home, state: emptyWitnessState() }));

    const conflict = await port.save({ expectedRevision: first.revision, home, state: emptyWitnessState() });

    expect(unwrapErr(conflict)).toEqual(WitnessStateErrors.revisionConflict({ expectedRevision: first.revision }));
  });

  it("imports the retired snapshot once and ignores a later change to the file", async () => {
    const home = freshHome();
    writeRetiredSnapshot({ home, text: snapshotText({ row: { witnessUserId: "U0PEER" } }) });
    const port = memoryPort();

    const first = unwrap(await port.read({ home }));
    writeRetiredSnapshot({ home, text: snapshotText({ row: { witnessUserId: "U0OTHER" } }) });
    const second = unwrap(await port.read({ home }));

    expect(first.state!.threads["k"]!.witnessUserId).toBe("U0PEER");
    expect(second.state!.threads["k"]!.witnessUserId).toBe("U0PEER");
  });

  it("refuses a corrupt retired snapshot rather than reading it as empty", async () => {
    const home = freshHome();
    writeRetiredSnapshot({ home, text: "{not json" });

    const error = unwrapErr(await memoryPort().read({ home }));

    expect(error.code).toBe("WITNESS_STATE_MALFORMED");
    expect(error.message).toContain("refusing to treat a corrupt snapshot as no threads");
  });

  it("refuses an unreachable store, and never reads the retired snapshot instead", async () => {
    const home = freshHome();
    writeRetiredSnapshot({ home, text: snapshotText({ row: { witnessUserId: "U0PEER" } }) });

    const error = unwrapErr(await unavailablePort().read({ home }));

    expect(error.code).toBe("WITNESS_STATE_STORE_UNAVAILABLE");
  });
});

describe("parseWitnessState", () => {
  it("refuses an unknown version", () => {
    const error = unwrapErr(parseWitnessState({ path: "/x", text: '{"threads":{},"version":2}' }));

    expect(error.code).toBe("WITNESS_STATE_MALFORMED");
  });

  it("refuses a thread with a negative day count", () => {
    const text = JSON.stringify({
      threads: {
        k: { channel: "C", dayCounts: { "2026-09-21": -1 }, lastObservedTs: ROOT, threadTs: ROOT, witnessUserId: "U" },
      },
      version: 1,
    });

    expect(unwrapErr(parseWitnessState({ path: "/x", text })).code).toBe("WITNESS_STATE_MALFORMED");
  });

  it("parses a row written before the own watch existed, peer only", () => {
    const state = unwrap(parseWitnessState({ path: "/x", text: snapshotText({ row: { witnessUserId: "U0PEER" } }) }));

    expect(state.threads["k"]!.witnessUserId).toBe("U0PEER");
    expect(state.threads["k"]!.ownTaggedTs).toBe(undefined);
  });

  it("parses an own-only row", () => {
    const state = unwrap(parseWitnessState({ path: "/x", text: snapshotText({ row: { ownTaggedTs: ROOT } }) }));

    expect(state.threads["k"]!.ownTaggedTs).toBe(ROOT);
    expect(state.threads["k"]!.witnessUserId).toBe(undefined);
  });

  it("refuses a row carrying neither watch", () => {
    const error = unwrapErr(parseWitnessState({ path: "/x", text: snapshotText({ row: {} }) }));

    expect(error.code).toBe("WITNESS_STATE_MALFORMED");
    expect(error.message).toContain("names a peer bot (witnessUserId) or this bot's own tag (ownTaggedTs)");
  });
});

describe("witnessGateOver", () => {
  it("saves the activated thread before answering admitted, pinned to the revision it holds", async () => {
    const saved: { state: WitnessState; expectedRevision: number | undefined }[] = [];
    const gate = witnessGateOver({
      initial: emptyWitnessState(),
      now: () => ROOT_MS,
      revision: undefined,
      save: (request) => {
        saved.push(request);
        return Promise.resolve(ok({ revision: 1 }));
      },
    });

    expect(unwrap(await gate.observe({ handOff: true, observation: TAGGED })).kind).toBe("admitted");
    expect(Object.keys(saved[0]!.state.threads)).toEqual([`C0OPS:${ROOT}`]);
    expect(saved[0]!.expectedRevision).toBe(undefined);
  });

  it("pins its next save to the revision its last save returned", async () => {
    const pinned: (number | undefined)[] = [];
    const gate = witnessGateOver({
      initial: emptyWitnessState(),
      now: () => ROOT_MS,
      revision: undefined,
      save: ({ expectedRevision }) => {
        pinned.push(expectedRevision);
        return Promise.resolve(ok({ revision: expectedRevision === undefined ? 1 : expectedRevision + 1 }));
      },
    });

    await gate.observe({ handOff: true, observation: TAGGED });
    await gate.observe({ handOff: true, observation: TAGGED });

    expect(pinned).toEqual([undefined, 1]);
  });

  it("saves nothing for a message in an unwitnessed thread", async () => {
    const saved: WitnessState[] = [];
    const gate = witnessGateOver({
      initial: emptyWitnessState(),
      now: () => ROOT_MS,
      revision: undefined,
      save: ({ state }) => {
        saved.push(state);
        return Promise.resolve(ok({ revision: 1 }));
      },
    });

    const verdict = await gate.observe({ handOff: true, observation: { ...TAGGED, activatesFor: undefined } });

    expect(unwrap(verdict).kind).toBe("inactive");
    expect(saved).toEqual([]);
  });

  it("answers the save failure, and keeps believing what the store holds", async () => {
    let failing = true;
    const gate = witnessGateOver({
      initial: emptyWitnessState(),
      now: () => ROOT_MS,
      revision: undefined,
      save: () =>
        Promise.resolve(
          failing ? err(WitnessStateErrors.revisionConflict({ expectedRevision: 3 })) : ok({ revision: 4 }),
        ),
    });
    const failed = await gate.observe({ handOff: true, observation: TAGGED });
    failing = false;
    const untagged = await gate.observe({ handOff: true, observation: { ...TAGGED, activatesFor: undefined } });

    expect(unwrapErr(failed).code).toBe("WITNESS_STATE_REVISION_CONFLICT");
    expect(unwrap(untagged).kind).toBe("inactive");
  });
});

describe("openWitnessGate", () => {
  it("persists through the port, so a second gate opened over the same store sees the thread", async () => {
    const store = memorySingletonStore();
    const home = freshHome();
    // 2030: the live gate runs on the wall clock, and a thread in the future is inside retention whenever
    // this runs — a past instant would fall out of the window as the calendar moved on.
    const future = "1900000000.000100";
    const observation = { ...TAGGED, messageTs: future, threadTs: future };
    unwrap(
      await unwrap(await openWitnessGate({ home, state: memoryPort({ store }) })).observe({
        handOff: true,
        observation,
      }),
    );

    const read = unwrap(await memoryPort({ store }).read({ home }));
    expect(Object.keys(read.state!.threads)).toEqual([`C0OPS:${future}`]);
  });

  it("refuses to open over an unreachable store", async () => {
    const opened = await openWitnessGate({ home: freshHome(), state: unavailablePort() });

    expect(unwrapErr(opened).code).toBe("WITNESS_STATE_STORE_UNAVAILABLE");
  });
});
