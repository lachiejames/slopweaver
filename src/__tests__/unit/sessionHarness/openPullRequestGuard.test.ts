/**
 * The first lifetime tripwire: a session cannot close, or park, while its run's own pull request is open and nothing
 * wakes on its checks. Every collaborator is a plain object — a harness that records what reached it, and reads that
 * answer from a script — so each verdict is driven with no ledger, journal or GitHub.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { RowPullRequests } from "../../../hand/rowPullRequest.js";
import { err, ok, unwrap, unwrapErr } from "../../../lib/result.js";
import { SessionHarnessErrors } from "../../../sessionHarness/errors.js";
import {
  judgeSessionClose,
  type OpenPullRequestGuardDeps,
  openPullRequestGuardedHarness,
  openPullRequestVerdict,
  productionOpenPullRequestGuardDeps,
} from "../../../sessionHarness/openPullRequestGuard.js";
import type { HarnessSession, SessionHarness } from "../../../sessionHarness/sessionHarness.js";
import { appendSessionEvent } from "../../../sessions/sessionStore.js";
import { stateHomePaths } from "../../../stateHome.js";

const SESSION: HarnessSession = {
  description: undefined,
  directory: "/work/tree-7",
  groupId: "window:1",
  handle: "workspace:7",
  id: "id-7",
  latestConversationMessage: undefined,
  latestSubmittedAtIso: undefined,
  latestSubmittedMessage: undefined,
  pinned: false,
  selected: false,
  title: undefined,
};

const OPEN_PULL: RowPullRequests = {
  branches: ["a-doc"],
  kind: "read",
  pulls: [{ number: 12, state: "OPEN", url: "https://github.com/acme/widget/pull/12" }],
  repo: "acme/widget",
};

const MERGED_PULL: RowPullRequests = {
  branches: ["a-doc"],
  kind: "read",
  pulls: [{ number: 12, state: "MERGED", url: "https://github.com/acme/widget/pull/12" }],
  repo: "acme/widget",
};

const HELD_OPEN =
  "a-doc: its run's own pull request is open, and landing it is its work: https://github.com/acme/widget/pull/12, " +
  "and nothing wakes on its checks — the session stays open until it merges or closes, or " +
  "`slopweaver handover park a-doc` journals a wake for it";

/** Reads answering from a script, counting the pull request reads so a short circuit is observable. */
function scriptedDeps({
  slug,
  parked = false,
  pulls = OPEN_PULL,
}: {
  slug: string | undefined;
  parked?: boolean;
  pulls?: RowPullRequests;
}): OpenPullRequestGuardDeps & { readonly pullReads: string[] } {
  const pullReads: string[] = [];
  return {
    parkedNow: () => parked,
    pullReads,
    readPullRequests: ({ slug: row }) => {
      pullReads.push(row);
      return Promise.resolve(pulls);
    },
    runOf: () => slug,
  };
}

/** A harness whose close and park always go through, recording each call that reached it. */
function recordingFake(): { readonly harness: SessionHarness; readonly reached: string[] } {
  const reached: string[] = [];
  const unsupported = () => Promise.resolve(ok(undefined));
  const harness: SessionHarness = {
    close: () => {
      reached.push("close");
      return Promise.resolve(ok({ forced: false, kind: "closed" as const }));
    },
    interrupt: unsupported,
    list: () => Promise.resolve(ok([SESSION])),
    message: () => Promise.resolve(ok({ disposition: "submitted" as const, interrupted: false })),
    park: ({ target }) => {
      reached.push("park");
      return Promise.resolve(ok({ forced: false, kind: "parked" as const, session: target.session }));
    },
    pressStop: () => {
      reached.push("pressStop");
      return Promise.resolve(ok(undefined));
    },
    resolve: () => Promise.resolve(ok({ session: SESSION })),
  };
  return { harness, reached };
}

describe("openPullRequestVerdict", () => {
  it("clears a whole read with no pull request open", () => {
    expect(openPullRequestVerdict({ answer: MERGED_PULL, slug: "a-doc" })).toEqual({ kind: "clear" });
  });

  it("holds an open one, naming it and the park that would let it close", () => {
    expect(openPullRequestVerdict({ answer: OPEN_PULL, slug: "a-doc" })).toEqual({ detail: HELD_OPEN, kind: "held" });
  });

  it("holds a read that did not answer, since an unseen pull request may be open", () => {
    expect(openPullRequestVerdict({ answer: { kind: "unread", why: "no token" }, slug: "a-doc" })).toEqual({
      detail:
        "a-doc: its own pull requests did not read — no token, and nothing wakes on its checks — the session stays " +
        "open until it merges or closes, or `slopweaver handover park a-doc` journals a wake for it",
      kind: "held",
    });
  });
});

describe("judgeSessionClose", () => {
  it("clears a session the ledger records no run for, reading no pull request", async () => {
    const deps = scriptedDeps({ slug: undefined });
    expect(await judgeSessionClose({ deps, session: SESSION })).toEqual({ kind: "clear" });
    expect(deps.pullReads).toEqual([]);
  });

  it("clears a run parked now, reading no pull request: the park is its wake", async () => {
    const deps = scriptedDeps({ parked: true, slug: "a-doc" });
    expect(await judgeSessionClose({ deps, session: SESSION })).toEqual({ kind: "clear" });
    expect(deps.pullReads).toEqual([]);
  });

  it("holds a run neither parked nor clear of an open pull request", async () => {
    const deps = scriptedDeps({ slug: "a-doc" });
    expect(await judgeSessionClose({ deps, session: SESSION })).toEqual({ detail: HELD_OPEN, kind: "held" });
    expect(deps.pullReads).toEqual(["a-doc"]);
  });

  it("clears a run whose pull request has landed", async () => {
    const deps = scriptedDeps({ pulls: MERGED_PULL, slug: "a-doc" });
    expect(await judgeSessionClose({ deps, session: SESSION })).toEqual({ kind: "clear" });
  });

  it("holds when the ledger will not read, naming the session", async () => {
    const deps: OpenPullRequestGuardDeps = {
      ...scriptedDeps({ slug: "a-doc" }),
      runOf: () => {
        throw new Error("line 3 does not read");
      },
    };
    expect(await judgeSessionClose({ deps, session: SESSION })).toEqual({
      detail:
        "the session ledger did not read (line 3 does not read), so whether workspace:7's run has an open pull request is unknown",
      kind: "held",
    });
  });

  it("holds when the run journal will not read, naming the run", async () => {
    const deps: OpenPullRequestGuardDeps = {
      ...scriptedDeps({ slug: "a-doc" }),
      parkedNow: () => {
        throw new Error("EACCES");
      },
    };
    expect(await judgeSessionClose({ deps, session: SESSION })).toEqual({
      detail: "a-doc's run journal did not read (EACCES), so whether a wake stands for its pull request is unknown",
      kind: "held",
    });
  });

  it("holds when the pull request read throws, as an unread answer", async () => {
    const deps: OpenPullRequestGuardDeps = {
      ...scriptedDeps({ slug: "a-doc" }),
      readPullRequests: () => {
        throw new Error("socket hang up");
      },
    };
    const verdict = await judgeSessionClose({ deps, session: SESSION });
    expect(verdict.kind).toBe("held");
    expect(verdict).toEqual({
      detail:
        "a-doc: its own pull requests did not read — the own pull request read threw: socket hang up, and nothing " +
        "wakes on its checks — the session stays open until it merges or closes, or `slopweaver handover park " +
        "a-doc` journals a wake for it",
      kind: "held",
    });
  });
});

describe("openPullRequestGuardedHarness", () => {
  it("answers a held close in place of the act, which never reaches the harness", async () => {
    const { harness, reached } = recordingFake();
    const guarded = openPullRequestGuardedHarness({ deps: scriptedDeps({ slug: "a-doc" }), harness });
    expect(unwrap(await guarded.close({ target: { session: SESSION } }))).toEqual({
      detail: HELD_OPEN,
      kind: "held",
      reason: "open-pull-request",
    });
    expect(reached).toEqual([]);
  });

  it("answers a held park with the session it was handed, which never reaches the harness", async () => {
    const { harness, reached } = recordingFake();
    const guarded = openPullRequestGuardedHarness({ deps: scriptedDeps({ slug: "a-doc" }), harness });
    expect(unwrap(await guarded.park({ mode: "force", target: { session: SESSION } }))).toEqual({
      detail: HELD_OPEN,
      kind: "held",
      reason: "open-pull-request",
      session: SESSION,
    });
    expect(reached).toEqual([]);
  });

  it("refuses a held card Stop press before it is made: a press ends the session whatever its close verb answers", async () => {
    const { harness, reached } = recordingFake();
    const guarded = openPullRequestGuardedHarness({ deps: scriptedDeps({ slug: "a-doc" }), harness });
    expect(unwrapErr(await guarded.pressStop({ target: { session: SESSION } }))).toEqual(
      SessionHarnessErrors.stopPressHeld({ detail: HELD_OPEN }),
    );
    expect(reached).toEqual([]);
  });

  it("passes a clear close, park and card Stop press through to the harness", async () => {
    const { harness, reached } = recordingFake();
    const guarded = openPullRequestGuardedHarness({ deps: scriptedDeps({ parked: true, slug: "a-doc" }), harness });
    expect(unwrap(await guarded.close({ target: { session: SESSION } }))).toEqual({ forced: false, kind: "closed" });
    expect(unwrap(await guarded.park({ mode: "bounded", target: { session: SESSION } }))).toEqual({
      forced: false,
      kind: "parked",
      session: SESSION,
    });
    expect(unwrap(await guarded.pressStop({ target: { session: SESSION } }))).toBe(undefined);
    expect(reached).toEqual(["close", "park", "pressStop"]);
  });

  it("passes a clear close's failure through unchanged", async () => {
    const { harness } = recordingFake();
    const gone = SessionHarnessErrors.sessionNotFound({ handle: "workspace:7", message: "no workspace:7" });
    const failing: SessionHarness = { ...harness, close: () => Promise.resolve(err(gone)) };
    const guarded = openPullRequestGuardedHarness({ deps: scriptedDeps({ slug: undefined }), harness: failing });
    expect(unwrapErr(await guarded.close({ target: { session: SESSION } }))).toEqual(gone);
  });
});

describe("productionOpenPullRequestGuardDeps", () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });

  /** A home whose session ledger holds one open row for SESSION, spawned for `a-doc`, with or without its board doc. */
  function homeWithRow({ doc = true }: { doc?: boolean } = {}): string {
    const home = mkdtempSync(join(tmpdir(), "pr-guard-"));
    homes.push(home);
    if (doc) {
      const handovers = stateHomePaths({ home }).handovers;
      mkdirSync(handovers, { recursive: true });
      writeFileSync(join(handovers, "a-doc.md"), "---\nslug: a-doc\nsummary: a thing\n---\n\nbody", "utf8");
    }
    appendSessionEvent({
      event: {
        branch: "a-doc",
        cwd: SESSION.directory,
        harness: "cmux",
        kind: "spawned",
        sessionId: SESSION.id,
        sessionKey: "a-doc",
        slug: "a-doc",
        surfaceRef: "surface:7",
        tsIso: "2026-12-02T00:00:00.000Z",
        workspaceId: SESSION.id,
        workspaceRef: SESSION.handle,
      },
      home,
    });
    return home;
  }

  it("names the run the session's open ledger row was spawned for", () => {
    const home = homeWithRow();
    expect(productionOpenPullRequestGuardDeps({ home }).runOf({ session: SESSION })).toBe("a-doc");
  });

  it("names no run for a row whose slug the board holds no doc for", () => {
    const home = homeWithRow({ doc: false });
    expect(productionOpenPullRequestGuardDeps({ home }).runOf({ session: SESSION })).toBe(undefined);
  });

  it("names no run for a session the ledger never recorded", () => {
    const home = homeWithRow();
    expect(
      productionOpenPullRequestGuardDeps({ home }).runOf({
        session: { ...SESSION, handle: "workspace:9", id: "id-9" },
      }),
    ).toBe(undefined);
  });

  it("reads a run with no journal as not parked", () => {
    const home = homeWithRow();
    expect(productionOpenPullRequestGuardDeps({ home }).parkedNow({ slug: "a-doc" })).toBe(false);
  });
});
