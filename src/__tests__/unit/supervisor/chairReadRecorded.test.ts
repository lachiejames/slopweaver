/**
 * The record decides who the chair is, and a workspace only locates it: no record is nobody, the record's workspace
 * id finds the tab to walk whatever cmux shows pinned or titled, and only the live session whose id the record names
 * is the chair. The filesystem round trip and the cmux walk are `chairRead.test.ts`'s.
 */
import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { ok } from "../../../lib/result.js";
import { judgeChair } from "../../../supervisor/chairGate.js";
import { FABLE_CHAIR_REQUIREMENT } from "../../../supervisor/chairPolicy.js";
import { readChairThrough, readRecordedChairSessionIdsThrough } from "../../../supervisor/chairRead.js";
import { UNMEASURED_CHAIR_HOST, UNRESOLVED_CHAIR_RECORD } from "../../../supervisor/recordedChairHost.js";
import {
  CODEX_PIN_HAS_NO_CLAUDE_CHAIR,
  callerPinBinding,
  recordedChairTarget,
} from "../../../supervisor/recordedChairTarget.js";
import {
  CHAIR_ID,
  CHAIR_PIN,
  claudeHome,
  FIXTURE,
  mintedClaudeHomes,
  PIN,
  STAMP,
  startsOf,
  workspace,
} from "./chairReadFixture.js";

afterEach(() => {
  for (const dir of mintedClaudeHomes.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("recordedChairTarget", () => {
  it("names nobody when no record exists, so no pinned, titled workspace is ever walked", () => {
    expect(recordedChairTarget({ disposition: { kind: "absent" } })).toStrictEqual({
      cause: "no-chair",
      kind: "unresolved",
      why: UNMEASURED_CHAIR_HOST,
    });
  });

  it("is unresolved, never nobody, for a record that will not read", () => {
    expect(recordedChairTarget({ disposition: { kind: "unreadable", named: [], why: "bad shape" } })).toStrictEqual({
      cause: "chair-record-unread",
      kind: "unresolved",
      why: `${UNRESOLVED_CHAIR_RECORD}: bad shape`,
    });
  });

  it("reads no Claude chair for a Codex thread in a cmux workspace", () => {
    expect(
      recordedChairTarget({
        disposition: { kind: "pin", record: { ...CHAIR_PIN, session: { host: "codex", id: "thread-1" } } },
      }),
    ).toStrictEqual({ cause: "codex-chair", kind: "unresolved", why: CODEX_PIN_HAS_NO_CLAUDE_CHAIR });
  });

  it("locates a Claude cmux record in its workspace", () => {
    expect(recordedChairTarget({ disposition: { kind: "pin", record: CHAIR_PIN } })).toStrictEqual({
      kind: "cmux",
      pin: CHAIR_PIN,
    });
  });
});

describe("readChairThrough, located by the record", () => {
  it("locates the record's workspace by id alone, unpinned or not, and never walks a pinned, titled stranger", async () => {
    const home = claudeHome({
      sessions: [{ pid: 72755, procStart: STAMP, sessionId: CHAIR_ID, transcript: FIXTURE }],
    });
    const asked: string[] = [];

    const read = await readChairThrough({
      claudeHome: home,
      pin: CHAIR_PIN,
      readStarts: () => ({ starts: startsOf(72755) }),
      client: {
        // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
        listWorkspaces: async () =>
          ok([workspace({ id: "12", pinned: true }), workspace({ id: "177", pinned: false })]),
        // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
        workspaceTop: async ({ workspaceId }) => {
          asked.push(workspaceId);
          return ok({ surfaces: 1, trees: [], ttys: [], unattributedTtyPids: [72755] });
        },
      },
    });

    expect(asked).toStrictEqual(["177"]);
    expect(read).toMatchObject({
      directory: "/wt/177",
      kind: "resolved",
      location: { kind: "cmux", workspaceId: "177" },
      sessions: [{ pid: 72755, sessionId: CHAIR_ID }],
    });
  });

  it("judges only the recorded session, never another Claude tab live in the same workspace", async () => {
    const home = claudeHome({
      sessions: [
        { pid: 111, procStart: STAMP, sessionId: CHAIR_ID, transcript: FIXTURE },
        { pid: 222, procStart: STAMP, sessionId: "b0000078-0000-4000-8000-000000000085", transcript: FIXTURE },
      ],
    });

    const read = await readChairThrough({
      claudeHome: home,
      pin: CHAIR_PIN,
      readStarts: () => ({ starts: startsOf(111, 222) }),
      client: {
        // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
        listWorkspaces: async () => ok([workspace({ id: "177", pinned: true })]),
        // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
        workspaceTop: async () => ok({ surfaces: 1, trees: [], ttys: [], unattributedTtyPids: [111, 222] }),
      },
    });

    expect(read).toMatchObject({ kind: "resolved", sessions: [{ pid: 111, sessionId: CHAIR_ID }] });
  });

  it("is not the chair when the record's workspace id matches but the live session id there differs", async () => {
    const home = claudeHome({
      sessions: [
        { pid: 111, procStart: STAMP, sessionId: "c1ea4ed0-0000-4000-8000-000000000001", transcript: FIXTURE },
      ],
    });

    const read = await readChairThrough({
      claudeHome: home,
      pin: CHAIR_PIN,
      readStarts: () => ({ starts: startsOf(111) }),
      client: {
        // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
        listWorkspaces: async () => ok([workspace({ id: "177", pinned: true })]),
        // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
        workspaceTop: async () => ok({ surfaces: 1, trees: [], ttys: [], unattributedTtyPids: [111] }),
      },
    });

    expect(read).toStrictEqual({
      cause: "chair-host-unmeasured",
      kind: "unresolved",
      why:
        `the supervisor pin record names Claude Code session ${CHAIR_ID} in workspace:177, and that session is not ` +
        "live there (live there: c1ea4ed0-0000-4000-8000-000000000001), so no session in that workspace is judged " +
        "as the chair",
    });
    expect(judgeChair({ read, requirement: FABLE_CHAIR_REQUIREMENT }).kind).toBe("refused");
  });
});

describe("readRecordedChairSessionIdsThrough", () => {
  it("lists only the recorded session among the workspace's live sessions, for the gauge's chair mark", async () => {
    const home = claudeHome({
      sessions: [
        { pid: 111, procStart: STAMP, sessionId: CHAIR_ID },
        { pid: 222, procStart: STAMP, sessionId: "b0000078-0000-4000-8000-000000000085" },
      ],
    });

    const read = await readRecordedChairSessionIdsThrough({
      claudeHome: home,
      pin: CHAIR_PIN,
      readStarts: () => ({ starts: startsOf(111, 222) }),
      client: {
        // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
        listWorkspaces: async () => ok([workspace({ id: "177", pinned: false })]),
        // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
        workspaceTop: async () => ok({ surfaces: 1, trees: [], ttys: [], unattributedTtyPids: [111, 222] }),
      },
    });

    expect(read).toStrictEqual({ kind: "resolved", sessions: [{ pid: 111, procStart: STAMP, sessionId: CHAIR_ID }] });
  });

  it("is unresolved when the record's workspace holds only a session under another id", async () => {
    const home = claudeHome({ sessions: [{ pid: 111, procStart: STAMP, sessionId: "c1ea4ed0" }] });

    const read = await readRecordedChairSessionIdsThrough({
      claudeHome: home,
      pin: CHAIR_PIN,
      readStarts: () => ({ starts: startsOf(111) }),
      client: {
        // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
        listWorkspaces: async () => ok([workspace({ id: "177", pinned: true })]),
        // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
        workspaceTop: async () => ok({ surfaces: 1, trees: [], ttys: [], unattributedTtyPids: [111] }),
      },
    });

    expect(read).toStrictEqual({
      kind: "unresolved",
      why:
        `the supervisor pin record names Claude Code session ${CHAIR_ID} in workspace:177, and that session is not ` +
        "live there (live there: c1ea4ed0), so no session in that workspace is judged as the chair",
    });
  });
});

describe("callerPinBinding", () => {
  it("reads a record that is there and will not read as unresolved, never as unrecorded", () => {
    const binding = callerPinBinding({
      disposition: { kind: "unreadable", named: [], why: "the supervisor pin does not parse as one record shape" },
      sessionId: PIN.session.id,
    });

    expect(binding).toStrictEqual({
      kind: "unresolved",
      why: "the supervisor pin does not parse as one record shape",
    });
  });

  it("reads no record as unrecorded, and the recorded session as the holder", () => {
    expect([
      callerPinBinding({ disposition: { kind: "absent" }, sessionId: PIN.session.id }),
      callerPinBinding({ disposition: { kind: "pin", record: PIN }, sessionId: PIN.session.id }),
    ]).toStrictEqual([{ kind: "unrecorded" }, { kind: "holder" }]);
  });
});
