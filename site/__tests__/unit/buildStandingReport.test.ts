import { describe, expect, it } from "vitest";

import { readConsoleBuildReport } from "../../lib/buildStandingReport";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);

describe("readConsoleBuildReport", () => {
  const payload = {
    head: { sha: SHA_A },
    mainline: {
      commits: [
        {
          committedIso: "2026-09-28T06:00:00Z",
          pullRequest: { number: 3, url: "https://github.com/lachiejames/slopweaver/pull/3" },
          sha: SHA_A,
          title: "newest",
        },
      ],
      limit: 50,
      truncated: false,
    },
    observedAtIso: "2026-09-28T06:59:00Z",
    problems: [],
    rebuild: { logPath: "/l", running: false },
    root: "/work/slopweaver",
    served: { kind: "production", live: true, port: 3000, sha: SHA_A, slot: ".next-serve-a", startedIso: "x" },
    upstream: { ahead: 0, behind: 0, fetchedAtIso: "2026-09-28T06:58:00Z", ref: "origin/main", sha: SHA_A },
  };

  it("reads the verb's document", () => {
    const read = readConsoleBuildReport({ payload })!;
    expect(read.served).toEqual({ kind: "production", live: true, sha: SHA_A, startedIso: "x" });
    expect(read.mainline.commits[0].pullRequest!.number).toBe(3);
    expect(read.upstream!.ref).toBe("origin/main");
    expect(read.rebuild.waiting).toBe(undefined);
  });

  it("reads a checkout with no upstream", () => {
    const { upstream: _upstream, ...noUpstream } = payload;
    expect(readConsoleBuildReport({ payload: noUpstream })!.upstream).toBe(undefined);
  });

  it("refuses a commit carrying a malformed sha", () => {
    const bad = {
      ...payload,
      mainline: { ...payload.mainline, commits: [{ ...payload.mainline.commits[0], sha: "x" }] },
    };
    expect(readConsoleBuildReport({ payload: bad })).toBe(undefined);
  });

  it("refuses a document that is not one", () => {
    expect(readConsoleBuildReport({ payload: [] })).toBe(undefined);
  });

  it("reads whether a commit changes the desktop app, and an absent flag as unknown", () => {
    const flagged = {
      ...payload,
      mainline: { ...payload.mainline, commits: [{ ...payload.mainline.commits[0], changesShell: true }] },
    };
    expect(readConsoleBuildReport({ payload: flagged })!.mainline.commits[0].changesShell).toBe(true);
    expect(readConsoleBuildReport({ payload })!.mainline.commits[0].changesShell).toBe(undefined);
  });

  it("refuses a commit whose app-change flag is not a boolean", () => {
    const bad = {
      ...payload,
      mainline: { ...payload.mainline, commits: [{ ...payload.mainline.commits[0], changesShell: "yes" }] },
    };
    expect(readConsoleBuildReport({ payload: bad })).toBe(undefined);
  });

  it("reads whether a commit changes the console, and an absent flag from an older verb as unknown", () => {
    const flagged = {
      ...payload,
      mainline: { ...payload.mainline, commits: [{ ...payload.mainline.commits[0], changesConsole: false }] },
    };
    expect(readConsoleBuildReport({ payload: flagged })!.mainline.commits[0].changesConsole).toBe(false);
    expect(readConsoleBuildReport({ payload })!.mainline.commits[0].changesConsole).toBe(undefined);
  });

  it("refuses a commit whose console-change flag is not a boolean", () => {
    const bad = {
      ...payload,
      mainline: { ...payload.mainline, commits: [{ ...payload.mainline.commits[0], changesConsole: 1 }] },
    };
    expect(readConsoleBuildReport({ payload: bad })).toBe(undefined);
  });

  it("refuses a history that repeats a commit, whose every count would overclaim", () => {
    const once = payload.mainline.commits[0];
    const repeated = { ...payload, mainline: { ...payload.mainline, commits: [once, once] } };
    expect(readConsoleBuildReport({ payload: repeated })).toBe(undefined);
  });

  describe("the installed app", () => {
    const stamp = { committedIso: "2026-10-08T06:48:50Z", sha: SHA_B, tree: "clean" };

    it("reads a verb older than the field as no comparison", () => {
      expect(readConsoleBuildReport({ payload })!.installedApp).toBe(undefined);
    });

    it("reads a comparison, with an unset fork the JSON dropped", () => {
      const compared = { ...payload, installedApp: { kind: "read", shellDiffers: false, stamp } };
      expect(readConsoleBuildReport({ payload: compared })!.installedApp).toEqual({
        forkSha: undefined,
        kind: "read",
        shellDiffers: false,
        stamp,
      });
    });

    it("reads a changed app with its fork, and an absent or unreadable bundle apart", () => {
      const changed = { ...payload, installedApp: { forkSha: SHA_C, kind: "read", shellDiffers: true, stamp } };
      expect(readConsoleBuildReport({ payload: changed })!.installedApp).toEqual({
        forkSha: SHA_C,
        kind: "read",
        shellDiffers: true,
        stamp,
      });
      const absent = { ...payload, installedApp: { kind: "absent" } };
      expect(readConsoleBuildReport({ payload: absent })!.installedApp).toEqual({ kind: "absent" });
      const unreadable = { ...payload, installedApp: { kind: "unreadable", why: "EACCES" } };
      expect(readConsoleBuildReport({ payload: unreadable })!.installedApp).toEqual({
        kind: "unreadable",
        why: "EACCES",
      });
    });

    it("refuses the whole reading when a present installed app is malformed", () => {
      const badFlag = { ...payload, installedApp: { kind: "read", shellDiffers: "no", stamp } };
      expect(readConsoleBuildReport({ payload: badFlag })).toBe(undefined);
      const badFork = { ...payload, installedApp: { forkSha: "x", kind: "read", shellDiffers: true, stamp } };
      expect(readConsoleBuildReport({ payload: badFork })).toBe(undefined);
      const badStamp = { ...payload, installedApp: { kind: "read", shellDiffers: true, stamp: { sha: SHA_B } } };
      expect(readConsoleBuildReport({ payload: badStamp })).toBe(undefined);
      const forkOnSame = { ...payload, installedApp: { forkSha: SHA_C, kind: "read", shellDiffers: false, stamp } };
      expect(readConsoleBuildReport({ payload: forkOnSame })).toBe(undefined);
      const badKind = { ...payload, installedApp: { kind: "gone" } };
      expect(readConsoleBuildReport({ payload: badKind })).toBe(undefined);
    });
  });
});
