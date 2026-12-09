import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { liveHelloRecorder, liveListenerBeatIfSupervised } from "../../../../../cli/commands/listen/selfRecord.js";
import { unwrap } from "../../../../../lib/result.js";
import { UNSCOPED } from "../../../../../live/listen/scope.js";
import type { ListenLog } from "../../../../../live/listen/socket.js";
import { ListenerStateErrors } from "../../../../../live/listen/supervise/errors.js";
import { readListenerArm } from "../../../../../live/listen/supervise/store.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../../ledgerFake.js";
import { memoryListenerPorts, unavailableListenerConnectionPort } from "../../../../listenerPortsFixture.js";
import { FIXTURE_OUTAGE_REASON } from "../../../../singletonRegisterFixture.js";

const FIXED_ISO = "2026-10-01T09:30:00.000Z";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A throwaway home, removed after the test. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "self-record-"));
  homes.push(home);
  return home;
}

/** Every path under `root` with its bytes (directories as `null`), sorted, so a whole-tree change is visible. */
function treeSnapshot({ root }: { root: string }): readonly (readonly [string, string | null])[] {
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .toSorted()
    .map((relative): readonly [string, string | null] => {
      const path = join(root, relative);
      return [relative, statSync(path).isDirectory() ? null : readFileSync(path, "utf8")];
    });
}

/** A progress log that keeps every line it was handed. */
function recordingLog(): { readonly lines: string[]; readonly log: ListenLog } {
  const lines: string[] = [];
  const log: ListenLog = ({ line }) => {
    lines.push(line);
  };
  return { lines, log };
}

const now = (): Date => new Date(FIXED_ISO);

describe("liveHelloRecorder", () => {
  it("writes the reported count with the injected instant, this pid and the arm id, narrating nothing", async () => {
    const home = freshHome();
    const { lines, log } = recordingLog();
    const { ports } = memoryListenerPorts({ now });
    const clockIso: NonNullable<Parameters<typeof liveHelloRecorder>[0]["clockIso"]> = () => FIXED_ISO;

    await liveHelloRecorder({ armId: "arm-7", clockIso, connections: ports.connections, home, progressLog: log })({
      connections: 3,
    });

    expect(unwrap(await ports.connections.read({ home }))).toEqual({
      armId: "arm-7",
      connections: 3,
      observedAtIso: FIXED_ISO,
      pid: process.pid,
    });
    expect(lines).toEqual([]);
  });

  it("samples the clock on each hello rather than once when the recorder is built", async () => {
    const home = freshHome();
    const { log } = recordingLog();
    const { ports } = memoryListenerPorts({ now });
    const instants = ["2026-10-01T09:30:00.000Z", "2026-10-01T09:31:00.000Z"];
    let calls = 0;
    const clockIso: NonNullable<Parameters<typeof liveHelloRecorder>[0]["clockIso"]> = () => {
      calls += 1;
      return instants[calls - 1]!;
    };

    const onHello = liveHelloRecorder({
      armId: undefined,
      clockIso,
      connections: ports.connections,
      home,
      progressLog: log,
    });
    expect(calls).toBe(0);
    await onHello({ connections: 1 });
    await onHello({ connections: 2 });

    expect(calls).toBe(2);
    expect(unwrap(await ports.connections.read({ home }))).toEqual({
      connections: 2,
      observedAtIso: "2026-10-01T09:31:00.000Z",
      pid: process.pid,
    });
  });

  it("narrates a store that refuses the reading and returns instead of throwing", async () => {
    const home = freshHome();
    const { lines, log } = recordingLog();

    await liveHelloRecorder({
      armId: "arm-7",
      clockIso: () => FIXED_ISO,
      connections: unavailableListenerConnectionPort(),
      home,
      progressLog: log,
    })({ connections: 3 });

    expect(lines).toEqual([
      `could not record the Socket Mode connection count — continuing: ${ListenerStateErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }).message}`,
    ]);
  });
});

describe("liveListenerBeatIfSupervised", () => {
  it("returns no writer for a hand-started listener and leaves a seeded home byte-for-byte unchanged", async () => {
    const home = freshHome();
    const { ports, arms } = memoryListenerPorts({ armSeed: ['{"kind":"armed"}'], now });
    const before = treeSnapshot({ root: home });
    const { lines, log } = recordingLog();

    const beat = await liveListenerBeatIfSupervised({
      armId: undefined,
      arms: ports.arms,
      events: ports.events,
      home,
      progressLog: log,
      scope: UNSCOPED,
      threadReplyChannels: [],
    });

    expect(beat).toBe(undefined);
    expect(treeSnapshot({ root: home })).toEqual(before);
    expect(arms.store.lines.length).toBe(1);
    expect(lines).toEqual([]);
  });

  it("writes no arm record when the armed journal line would not append, so no clear can erase the only evidence", async () => {
    // An arm record written over a failed append, later cleared, left an install reading as never armed.
    const home = freshHome();
    const { ports, arms } = memoryListenerPorts({ now });
    arms.failNext({ code: "storeUnavailable" });
    const { lines, log } = recordingLog();

    const beat = await liveListenerBeatIfSupervised({
      armId: "arm-9",
      arms: ports.arms,
      events: ports.events,
      home,
      progressLog: log,
      scope: UNSCOPED,
      threadReplyChannels: [],
    });
    beat!.stop();

    expect(unwrap(readListenerArm({ home }))).toBe(undefined);
    expect(lines).toEqual([
      `could not journal this listener's arm — continuing unsupervised: ${ListenerStateErrors.storeUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON }).message}`,
    ]);
  });

  it("journals the armed line in the store and records the arm when the append lands", async () => {
    const home = freshHome();
    const { ports } = memoryListenerPorts({ now });
    const { lines, log } = recordingLog();

    const beat = await liveListenerBeatIfSupervised({
      armId: "arm-3",
      arms: ports.arms,
      events: ports.events,
      home,
      progressLog: log,
      scope: UNSCOPED,
      threadReplyChannels: [],
    });
    beat!.stop();

    const journal = unwrap(await ports.arms.readAll({ home }));
    expect(journal.events.map((event) => [event.kind, event.armId])).toEqual([["armed", "arm-3"]]);
    expect(unwrap(readListenerArm({ home }))!.armId).toBe("arm-3");
    const published = unwrap(await ports.events.readAfter({ afterSeq: 0, home, limit: 10 }));
    expect(published.entries.map((entry) => [entry.event.source, entry.event.kind])).toEqual([["listener", "armed"]]);
  });
});
