/**
 * The poll record on disk: a genuine round-trip through a temp home, the change token beside each instant, the
 * ten-minute prune, the pre-token record shape, and the fail-open reads.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { pollGateFileIn, pollGatePath, readPollRecord, recordPoll } from "../../../admit/pollGateStore.js";
import { unwrap } from "../../../lib/result.js";
import { liveRuntimePaths } from "../../../stateRuntime.js";
import { dyingAtomicWriter } from "../../dyingAtomicWriter.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A fresh Slopweaver home. */
function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-poll-gate-"));
  homes.push(home);
  return home;
}

/** One session's record file under a fresh home's runtime directory. */
function recordFile({ sessionId }: { sessionId: string }): string {
  return pollGatePath({ home: tempHome(), sessionId })!;
}

describe("pollGateFileIn", () => {
  it("names one file per session under the poll-gate directory", () => {
    expect(pollGateFileIn({ pollGateDir: "/r/poll-gate", sessionId: "abc-123" })).toBe("/r/poll-gate/abc-123.json");
  });

  it("reduces a hostile session id to a safe filename", () => {
    expect(pollGateFileIn({ pollGateDir: "/r/poll-gate", sessionId: "../../etc/passwd" })).toBe(
      "/r/poll-gate/______etc_passwd.json",
    );
  });

  it("falls back to unknown for an empty id", () => {
    expect(pollGateFileIn({ pollGateDir: "/r/poll-gate", sessionId: "" })).toBe("/r/poll-gate/unknown.json");
  });
});

describe("pollGatePath", () => {
  it("names the file under the home's runtime directory, and a write there leaves the home's live/ untouched", () => {
    const home = tempHome();
    const path = pollGatePath({ home, sessionId: "abc-123" })!;
    expect(path).toBe(join(unwrap(liveRuntimePaths({ home })).pollGateDir, "abc-123.json"));
    recordPoll({ fingerprint: undefined, nowMs: 1_000, path, target: "pid:1" });
    expect([...readPollRecord({ path })]).toEqual([["pid:1", { atMs: 1_000 }]]);
    expect(existsSync(join(home, "live"))).toBe(false);
  });

  it("answers undefined, never a path under the home, when the home has no real path", () => {
    expect(pollGatePath({ home: join(tempHome(), "absent"), sessionId: "abc-123" })).toBeUndefined();
  });
});

describe("recordPoll and readPollRecord", () => {
  it("round-trips a target and its change token through the file", () => {
    const path = recordFile({ sessionId: "s1" });
    recordPoll({ fingerprint: "a.log\u000012\u00004000", nowMs: 5_000, path, target: "/tmp/a.log" });
    expect([...readPollRecord({ path })]).toEqual([
      ["/tmp/a.log", { atMs: 5_000, fingerprint: "a.log\u000012\u00004000" }],
    ]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      seen: { "/tmp/a.log": { atMs: 5_000, fingerprint: "a.log\u000012\u00004000" } },
    });
  });

  it("writes no token key for a target that has none", () => {
    const path = recordFile({ sessionId: "s1" });
    recordPoll({ fingerprint: undefined, nowMs: 5_000, path, target: "pid:1" });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ seen: { "pid:1": { atMs: 5_000 } } });
  });

  it("overwrites the same target with the later instant and token, and keeps the others", () => {
    const path = recordFile({ sessionId: "s1" });
    recordPoll({ fingerprint: "v1", nowMs: 1_000, path, target: "/tmp/b.log" });
    recordPoll({ fingerprint: undefined, nowMs: 2_000, path, target: "task:x" });
    recordPoll({ fingerprint: "v2", nowMs: 3_000, path, target: "/tmp/b.log" });
    expect(new Map(readPollRecord({ path }))).toEqual(
      new Map([
        ["task:x", { atMs: 2_000 }],
        ["/tmp/b.log", { atMs: 3_000, fingerprint: "v2" }],
      ]),
    );
  });

  it("prunes entries older than ten minutes on write", () => {
    const path = recordFile({ sessionId: "s1" });
    recordPoll({ fingerprint: undefined, nowMs: 0, path, target: "old" });
    recordPoll({ fingerprint: undefined, nowMs: 10 * 60_000 + 1, path, target: "new" });
    expect([...readPollRecord({ path })]).toEqual([["new", { atMs: 10 * 60_000 + 1 }]]);
  });

  it("keeps the old record whole when a rewrite dies part-way, and leaves no staged sibling", () => {
    const path = recordFile({ sessionId: "s1" });
    recordPoll({ fingerprint: undefined, nowMs: 1_000, path, target: "pid:1" });
    const before = readFileSync(path, "utf8");

    recordPoll({ fingerprint: undefined, nowMs: 2_000, path, target: "task:x", writeAtomic: dyingAtomicWriter });

    expect(readFileSync(path, "utf8")).toBe(before);
    expect(readdirSync(dirname(path))).toEqual(["s1.json"]);
  });

  it("reads an absent file as empty", () => {
    expect(readPollRecord({ path: recordFile({ sessionId: "none" }) }).size).toBe(0);
  });

  it("reads a record written before change tokens existed as instants with no token", () => {
    const path = recordFile({ sessionId: "legacy" });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ seen: { "/tmp/c.log": 7_000 } }), "utf8");
    expect([...readPollRecord({ path })]).toEqual([["/tmp/c.log", { atMs: 7_000 }]]);
  });

  it("keeps a legacy entry across a later write, pruned by its own instant", () => {
    const path = recordFile({ sessionId: "legacy" });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ seen: { "/tmp/c.log": 7_000 } }), "utf8");
    recordPoll({ fingerprint: "t", nowMs: 8_000, path, target: "/tmp/d.log" });
    expect(new Map(readPollRecord({ path }))).toEqual(
      new Map([
        ["/tmp/c.log", { atMs: 7_000 }],
        ["/tmp/d.log", { atMs: 8_000, fingerprint: "t" }],
      ]),
    );
  });

  it("reads a malformed file as empty, and drops entries with no usable instant", () => {
    const path = recordFile({ sessionId: "bad" });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "{not json", "utf8");
    expect(readPollRecord({ path }).size).toBe(0);
    writeFileSync(
      path,
      JSON.stringify({ seen: { a: "soon", b: 7, c: { atMs: "x" }, d: { fingerprint: "f" } } }),
      "utf8",
    );
    expect([...readPollRecord({ path })]).toEqual([["b", { atMs: 7 }]]);
  });

  it("drops a token that is not a string and keeps the instant", () => {
    const path = recordFile({ sessionId: "bad" });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ seen: { e: { atMs: 9, fingerprint: 42 } } }), "utf8");
    expect([...readPollRecord({ path })]).toEqual([["e", { atMs: 9 }]]);
  });
});
