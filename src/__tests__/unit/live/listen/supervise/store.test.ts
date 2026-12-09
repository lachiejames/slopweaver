// The arm journal and the Socket Mode connection reading left this file's module for the store; their cases are the
// port's own, over the in-memory registers, in `./ports.test.ts`.
// deleted-with-code: readSocketConnectionObservation, writeSocketConnectionObservation, appendListenerArmEvent, readListenerArmEvents
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import type { ListenerHeartbeat } from "../../../../../live/listen/supervise/heartbeat.js";
import type { ListenerArm } from "../../../../../live/listen/supervise/liveness.js";
import {
  clearListenerArm,
  listenerLogPath,
  listenerLogsDir,
  listenerMentionsPath,
  readListenerArm,
  readListenerHeartbeat,
  writeListenerArm,
  writeListenerHeartbeat,
} from "../../../../../live/listen/supervise/store.js";
import { liveRuntimePaths } from "../../../../../stateRuntime.js";

const runtimeListener = ({ home: dir }: { home: string }) => unwrap(liveRuntimePaths({ home: dir })).listener;

// Every fixture directory this file has minted, so `afterEach` can remove them.
const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-listener-"));
  fixtureDirs.push(dir);
  return dir;
};

const arm: ListenerArm = {
  armId: "arm-1",
  logPath: "/tmp/arm-1.log",
  pid: 4242,
  scope: { channels: ["D0SYN000001"], kind: "channels" },
  startedAtIso: "2026-08-23T03:00:00.000Z",
  threadReplyChannels: [],
};

const heartbeat: ListenerHeartbeat = {
  armId: "arm-1",
  lastSocketEventAtIso: "2026-08-23T03:00:01.000Z",
  pid: 4242,
  socketState: "connected",
  socketStateSinceIso: "2026-08-23T03:00:01.000Z",
  writtenAtIso: "2026-08-23T03:00:02.000Z",
};

describe("the arm record", () => {
  it("reads back undefined when nothing has ever been armed", () => {
    const read = readListenerArm({ home: home() });
    expect(read.isOk()).toBe(true);
    expect(unwrap(read)).toBe(undefined);
  });

  it("round-trips through the real filesystem", () => {
    const dir = home();
    expect(writeListenerArm({ arm, home: dir }).isOk()).toBe(true);
    expect(unwrap(readListenerArm({ home: dir }))).toEqual(arm);
    expect(existsSync(runtimeListener({ home: dir }).armJson)).toBe(true);
    expect(existsSync(join(dir, "live"))).toBe(false);
  });

  it("REFUSES a corrupt record rather than reading it as unarmed — the two-listener defect", () => {
    const dir = home();
    const path = runtimeListener({ home: dir }).armJson;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "{not json", "utf8");
    const read = readListenerArm({ home: dir });
    expect(read.isErr()).toBe(true);
    expect(unwrapErr(read).code).toBe("LISTENER_STATE_MALFORMED_JSON");
  });

  it("refuses a well-formed JSON record that is not an arm", () => {
    const dir = home();
    const path = runtimeListener({ home: dir }).armJson;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '{"armId":"a"}', "utf8");
    const read = readListenerArm({ home: dir });
    expect(read.isErr()).toBe(true);
    expect(unwrapErr(read).code).toBe("LISTENER_STATE_INVALID");
  });

  it("clears the record, and clearing nothing is success", () => {
    const dir = home();
    expect(clearListenerArm({ home: dir }).isOk()).toBe(true);
    expect(writeListenerArm({ arm, home: dir }).isOk()).toBe(true);
    expect(clearListenerArm({ home: dir }).isOk()).toBe(true);
    expect(unwrap(readListenerArm({ home: dir }))).toBe(undefined);
  });
});

describe("the heartbeat file", () => {
  it("reads back undefined before the listener has ever beaten", () => {
    expect(unwrap(readListenerHeartbeat({ home: home() }))).toBe(undefined);
  });

  it("round-trips through the real filesystem", () => {
    const dir = home();
    expect(writeListenerHeartbeat({ heartbeat, home: dir }).isOk()).toBe(true);
    expect(unwrap(readListenerHeartbeat({ home: dir }))).toEqual(heartbeat);
    expect(existsSync(runtimeListener({ home: dir }).heartbeatJson)).toBe(true);
    expect(existsSync(join(dir, "live"))).toBe(false);
  });

  it("is REWRITTEN whole, so a new arm's beat replaces the old one instead of appending behind it", () => {
    const dir = home();
    writeListenerHeartbeat({ heartbeat, home: dir });
    const second: ListenerHeartbeat = { ...heartbeat, armId: "arm-2", writtenAtIso: "2026-08-23T03:05:00.000Z" };
    writeListenerHeartbeat({ heartbeat: second, home: dir });
    expect(unwrap(readListenerHeartbeat({ home: dir }))).toEqual(second);
  });
});

describe("listenerLogPath and listenerMentionsPath", () => {
  it("give every arm its OWN files — the measured fix for a shared append log", () => {
    const logsDir = unwrap(listenerLogsDir({ home: home() }));
    expect(listenerLogPath({ armId: "arm-1", logsDir })).not.toBe(listenerLogPath({ armId: "arm-2", logsDir }));
    expect(listenerLogPath({ armId: "arm-1", logsDir })).toBe(join(logsDir, "arm-1.err"));
  });

  it("keep the two streams in DIFFERENT files, because stdout is the loop's trigger and stderr is narration", () => {
    const dir = home();
    const logsDir = unwrap(listenerLogsDir({ home: dir }));
    expect(listenerMentionsPath({ armId: "arm-1", logsDir })).toBe(join(logsDir, "arm-1.jsonl"));
    expect(listenerMentionsPath({ armId: "arm-1", logsDir })).not.toBe(listenerLogPath({ armId: "arm-1", logsDir }));
  });

  it("resolve in the home's runtime directory, never under the home", () => {
    const dir = home();
    expect(unwrap(listenerLogsDir({ home: dir }))).toBe(runtimeListener({ home: dir }).logsDir);
    expect(unwrap(listenerLogsDir({ home: dir })).startsWith(dir)).toBe(false);
  });

  it("reports a home with no real path as an unavailable runtime directory", () => {
    const error = unwrapErr(listenerLogsDir({ home: join(home(), "absent") }));
    expect(error.code).toBe("LISTENER_STATE_RUNTIME_UNAVAILABLE");
  });
});
