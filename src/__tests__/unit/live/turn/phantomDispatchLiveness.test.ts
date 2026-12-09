/**
 * phantomDispatch's two PURE readings — whether a recorded workspace still holds a live host, and how long a
 * validated answer has sat unposted. The phantom's effects (the screen read, the sweep, the dispatch-failed event)
 * stay in `./phantomDispatch.test.ts`, whose header names the defect both files cover.
 */
import { describe, expect, it } from "vitest";

import { CmuxErrors } from "../../../../cmux/errors.js";
import { classifyWorkspaceLiveness, isWorkspaceNotFound, workspaceGone } from "../../../../cmux/liveness.js";
import { uncarriedAnswerDetail } from "../../../../live/turn/dispatch.js";

const WORKSPACE_ID = "a0000011-0000-4000-8000-000000000012";

describe("phantomDispatch — classifyWorkspaceLiveness", () => {
  it("calls a workspace running the host alive, naming the process that proves it", () => {
    const liveness = classifyWorkspaceLiveness({
      // Measured live: cmux reports a Claude Code process by its VERSION, never as `claude`.
      processes: [
        { children: [{ children: [], name: "caffeinate", pid: 2 }], name: "2.1.241", pid: 75199 },
        { children: [], name: "sleep", pid: 3 },
        { children: [{ children: [], name: "zsh", pid: 5 }], name: "zsh", pid: 4 },
      ],
      workspaceId: WORKSPACE_ID,
    });
    expect(liveness.kind).toBe("alive");
    expect(liveness).toStrictEqual({ kind: "alive", pid: 75199, process: "2.1.241", workspaceId: WORKSPACE_ID });
  });

  it("calls a workspace holding only an idle shell a host-exited phantom", () => {
    const liveness = classifyWorkspaceLiveness({
      processes: [
        { children: [], name: "sleep", pid: 3 },
        { children: [{ children: [], name: "zsh", pid: 5 }], name: "-zsh", pid: 4 },
      ],
      workspaceId: WORKSPACE_ID,
    });
    expect(liveness.kind).toBe("phantom");
    expect(liveness).toStrictEqual({
      kind: "phantom",
      reason: `cmux still lists workspace ${WORKSPACE_ID}, but nothing is running in it beyond an idle shell — the host exited`,
      why: "host-exited",
      workspaceId: WORKSPACE_ID,
    });
  });

  it("calls an empty tree a host-exited phantom too", () => {
    expect(classifyWorkspaceLiveness({ processes: [], workspaceId: WORKSPACE_ID }).kind).toBe("phantom");
  });

  it("finds a host nested under the surface's own shell rather than calling it a phantom", () => {
    const liveness = classifyWorkspaceLiveness({
      processes: [{ children: [{ children: [], name: "2.1.240", pid: 99 }], name: "zsh", pid: 4 }],
      workspaceId: WORKSPACE_ID,
    });
    expect(liveness.kind).toBe("alive");
  });

  it("names a workspace cmux no longer lists a workspace-gone phantom", () => {
    expect(workspaceGone({ workspaceId: WORKSPACE_ID })).toStrictEqual({
      kind: "phantom",
      reason: `cmux has no workspace ${WORKSPACE_ID} — the workspace this dispatch recorded is gone`,
      why: "workspace-gone",
      workspaceId: WORKSPACE_ID,
    });
  });

  it("reads a not_found by its code, and every other cmux failure as a broken oracle", () => {
    const notFound = CmuxErrors.callFailed({
      cmuxCode: "not_found",
      message: `no live cmux workspace answers to ${WORKSPACE_ID}`,
      method: "workspace.list",
    });
    expect(isWorkspaceNotFound({ error: notFound })).toBe(true);
    expect(
      isWorkspaceNotFound({
        error: CmuxErrors.callFailed({ cmuxCode: "internal_error", message: "boom", method: "workspace.list" }),
      }),
    ).toBe(false);
  });
});
describe("uncarriedAnswerDetail — the same stall from the other end", () => {
  it("says nothing while a fresh completion is still ordinary", () => {
    expect(
      uncarriedAnswerDetail({ nowIso: "2026-08-24T04:43:40.000Z", recordedAtIso: "2026-08-24T04:42:40.000Z" }),
    ).toBeUndefined();
  });

  it("names how long an answer has been waiting once the silence is worth reporting", () => {
    expect(
      uncarriedAnswerDetail({ nowIso: "2026-08-24T05:22:40.000Z", recordedAtIso: "2026-08-24T04:42:40.000Z" }),
    ).toBe(
      "ready and unposted for 40m — the worker validated this answer but has not taken it through the door; check its workspace and its reviewer",
    );
  });

  it("says nothing for a marker written before the field existed, rather than guessing", () => {
    expect(uncarriedAnswerDetail({ nowIso: "2026-08-24T05:22:40.000Z", recordedAtIso: undefined })).toBeUndefined();
  });

  it("says nothing for an unparseable instant", () => {
    expect(uncarriedAnswerDetail({ nowIso: "2026-08-24T05:22:40.000Z", recordedAtIso: "not-a-time" })).toBeUndefined();
  });
});
