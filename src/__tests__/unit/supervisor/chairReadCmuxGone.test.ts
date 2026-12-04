/**
 * A cmux chair the supervisor-pin record names is GONE only on cmux's strict word: the everyday walk answers `no-chair`,
 * the record names a cmux workspace, and the strict inventory reads whole and lists no workspace with its id. Every
 * other path keeps the everyday read, and with no record the strict inventory is never asked. The client is a plain
 * fake object, a seam and not a mock.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { type CmuxError, CmuxErrors } from "../../../cmux/errors.js";
import type { CmuxWorkspaceTop } from "../../../cmux/processTree.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { SUPERVISOR_WORKSPACE_TITLE } from "../../../live/standing/supervisor.js";
import type { CmuxSupervisorPinRecord } from "../../../sessions/supervisorPin.js";
import type { ChairRead } from "../../../supervisor/chairGate.js";
import { readCmuxChairForPinThrough } from "../../../supervisor/chairReadForPin.js";

/** Every temp `~/.claude` this file minted, removed after each test. */
const minted: string[] = [];

afterEach(() => {
  for (const dir of minted.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/**
 * The reason an unresolved read carries, throwing on any other kind so an assertion never branches.
 *
 * @param read the chair read under test
 * @returns its `why`
 */
function unresolvedWhy({ read }: { read: ChairRead }): string {
  if (read.kind !== "unresolved") {
    throw new Error(`expected an unresolved chair read, got ${read.kind}`);
  }
  return read.why;
}

/**
 * An empty throwaway `~/.claude`: no read here reaches a session.
 *
 * @returns the directory
 */
function claudeHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "chair-gone-"));
  minted.push(dir);
  mkdirSync(join(dir, "sessions"));
  return dir;
}

/** The predecessor's cmux pin record, naming a workspace the everyday walk no longer finds pinned. */
const PIN: CmuxSupervisorPinRecord = {
  pinnedAtIso: "2026-12-03T05:33:12.184Z",
  session: { host: "claude-code", id: "a0000023-0000-4000-8000-000000000026" },
  workspaceId: "9E1CE0D3-0000-4000-8000-000000000177",
  workspaceRef: "workspace:177",
};

/** One cmux workspace with the supervisor's title. */
function workspace({ id, pinned }: { id: string; pinned: boolean }): CmuxWorkspaceSummary {
  return {
    currentDirectory: `/wt/${id}`,
    description: undefined,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned,
    selected: false,
    title: SUPERVISOR_WORKSPACE_TITLE,
    windowId: "w1",
    workspaceId: id,
    workspaceRef: `workspace:${id}`,
  };
}

/** A `system.top` reply reporting nothing for the tab. */
const EMPTY_TOP = { surfaces: 1, trees: [], ttys: [], unattributedTtyPids: [] } satisfies CmuxWorkspaceTop;

/**
 * A fake client: the everyday list, the strict list, and how many times the strict list was asked.
 *
 * @param everyday what the everyday `listWorkspaces` answers
 * @param strict what `listWorkspacesStrict` answers
 * @returns the client and its strict-call counter
 */
function fakeClient({
  everyday,
  strict,
}: {
  everyday: Result<readonly CmuxWorkspaceSummary[], CmuxError>;
  strict: Result<readonly CmuxWorkspaceSummary[], CmuxError>;
}): {
  client: Parameters<typeof readCmuxChairForPinThrough>[0]["client"];
  strictCalls: () => number;
} {
  let calls = 0;
  return {
    client: {
      // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
      listWorkspaces: async () => everyday,
      listWorkspacesStrict: async () => {
        calls += 1;
        return strict;
      },
      // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
      workspaceTop: async () => ok(EMPTY_TOP),
    },
    strictCalls: () => calls,
  };
}

describe("readCmuxChairForPinThrough", () => {
  it("calls a recorded workspace gone when the everyday walk finds no chair and the strict inventory lacks it", async () => {
    const { client, strictCalls } = fakeClient({
      everyday: ok([workspace({ id: "12", pinned: false })]),
      strict: ok([workspace({ id: "12", pinned: false })]),
    });

    const read = await readCmuxChairForPinThrough({
      claudeHome: claudeHome(),
      client,
      pin: PIN,
      readStarts: () => ({ starts: new Map() }),
    });

    expect(strictCalls()).toBe(1);
    expect(read).toStrictEqual({
      cause: "gone-chair",
      chairLabel: "workspace:177",
      kind: "unresolved",
      why: "cmux's strict inventory lists no workspace workspace:177",
    });
  });

  it("keeps no-chair, never gone, when the strict inventory still lists the recorded workspace", async () => {
    const { client } = fakeClient({
      everyday: ok([workspace({ id: "12", pinned: false })]),
      strict: ok([workspace({ id: PIN.workspaceId, pinned: false })]),
    });

    const read = await readCmuxChairForPinThrough({
      claudeHome: claudeHome(),
      client,
      pin: PIN,
      readStarts: () => ({ starts: new Map() }),
    });

    expect(read).toMatchObject({ cause: "no-chair", kind: "unresolved" });
    expect(unresolvedWhy({ read })).toContain("not called gone");
    expect(unresolvedWhy({ read })).toContain("the strict inventory lists it");
  });

  it("keeps no-chair, never gone, when the strict inventory times out", async () => {
    const { client } = fakeClient({
      everyday: ok([workspace({ id: "12", pinned: false })]),
      strict: err(CmuxErrors.timedOut({ method: "workspace.list", timeoutMs: 15_000 })),
    });

    const read = await readCmuxChairForPinThrough({
      claudeHome: claudeHome(),
      client,
      pin: PIN,
      readStarts: () => ({ starts: new Map() }),
    });

    expect(read).toMatchObject({ cause: "no-chair", kind: "unresolved" });
    expect(unresolvedWhy({ read })).toContain("cmux workspace.list did not answer within 15000ms");
  });

  it("keeps no-chair, never gone, when the strict inventory's socket is unavailable", async () => {
    const { client } = fakeClient({
      everyday: ok([workspace({ id: "12", pinned: false })]),
      strict: err(CmuxErrors.socketUnavailable({ detail: "ENOENT", socketPath: "/tmp/cmux.sock" })),
    });

    const read = await readCmuxChairForPinThrough({
      claudeHome: claudeHome(),
      client,
      pin: PIN,
      readStarts: () => ({ starts: new Map() }),
    });

    expect(read).toMatchObject({ cause: "no-chair", kind: "unresolved" });
    expect(unresolvedWhy({ read })).toContain("cmux control socket unavailable at /tmp/cmux.sock: ENOENT");
  });

  it("asks no strict inventory, and keeps no-chair, when no cmux pin is recorded", async () => {
    const { client, strictCalls } = fakeClient({
      everyday: ok([workspace({ id: "12", pinned: false })]),
      strict: ok([]),
    });

    const read = await readCmuxChairForPinThrough({
      claudeHome: claudeHome(),
      client,
      pin: undefined,
      readStarts: () => ({ starts: new Map() }),
    });

    expect(strictCalls()).toBe(0);
    expect(read).toMatchObject({ cause: "no-chair", kind: "unresolved" });
  });

  it("asks no strict inventory when the everyday walk itself timed out: silence is cmux-unanswered, never gone", async () => {
    const { client, strictCalls } = fakeClient({
      everyday: err(CmuxErrors.timedOut({ method: "workspace.list", timeoutMs: 15_000 })),
      strict: ok([]),
    });

    const read = await readCmuxChairForPinThrough({
      claudeHome: claudeHome(),
      client,
      pin: PIN,
      readStarts: () => ({ starts: new Map() }),
    });

    expect(strictCalls()).toBe(0);
    expect(read).toMatchObject({ cause: "cmux-unanswered", kind: "unresolved" });
  });
});
