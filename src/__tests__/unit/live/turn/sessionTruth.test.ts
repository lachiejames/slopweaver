/**
 * The two reductions to one host-neutral session truth: cmux's workspace liveness kept word for word, and the app's
 * lifecycle read — `starting`, `idle` and `running` alive, `failed` and `absent` phantom, an unreadable app unknown and
 * never a phantom. Pure: a literal in, a truth out.
 */
import { describe, expect, it } from "vitest";

import { classifyWorkspaceLiveness, workspaceGone } from "../../../../cmux/liveness.js";
import { err, ok } from "../../../../lib/result.js";
import { truthOfAppLifecycle, truthOfWorkspaceLiveness } from "../../../../live/turn/sessionTruth.js";
import { SessionHarnessErrors } from "../../../../sessionHarness/errors.js";

describe("truthOfWorkspaceLiveness", () => {
  it("reads an alive workspace as alive", () => {
    expect(
      truthOfWorkspaceLiveness({
        liveness: { kind: "alive", pid: 75199, process: "claude", workspaceId: "id-workspace:1" },
      }),
    ).toStrictEqual({ kind: "alive" });
  });

  it("keeps a gone workspace's reason and its absence word", () => {
    expect(truthOfWorkspaceLiveness({ liveness: workspaceGone({ workspaceId: "id-workspace:1" }) })).toStrictEqual({
      kind: "phantom",
      reason: "cmux has no workspace id-workspace:1 — the workspace this dispatch recorded is gone",
      why: "workspace-gone",
    });
  });

  it("keeps an exited host's absence word", () => {
    const truth = truthOfWorkspaceLiveness({
      liveness: classifyWorkspaceLiveness({
        processes: [{ children: [], name: "zsh", pid: 1 }],
        workspaceId: "id-workspace:1",
      }),
    });
    expect(truth).toStrictEqual({
      kind: "phantom",
      reason:
        "cmux still lists workspace id-workspace:1, but nothing is running in it beyond an idle shell — the host exited",
      why: "host-exited",
    });
  });

  it("never turns an unanswerable socket into a phantom", () => {
    expect(
      truthOfWorkspaceLiveness({
        liveness: { kind: "unknown", reason: "the cmux socket did not answer", workspaceId: "id-workspace:1" },
      }),
    ).toStrictEqual({ kind: "unknown", reason: "the cmux socket did not answer" });
  });
});

describe("truthOfAppLifecycle", () => {
  it.each(["starting", "idle", "running"] as const)("reads a %s app session as alive", (lifecycle) => {
    expect(truthOfAppLifecycle({ handle: "app:abc-1", lifecycle: ok(lifecycle) })).toStrictEqual({ kind: "alive" });
  });

  it("reads a failed app session as a phantom whose host exited", () => {
    expect(truthOfAppLifecycle({ handle: "app:abc-1", lifecycle: ok("failed") })).toStrictEqual({
      kind: "phantom",
      reason: "the desktop app reports app session app:abc-1 failed",
      why: "host-exited",
    });
  });

  it("reads an absent app session as a phantom that is gone", () => {
    expect(truthOfAppLifecycle({ handle: "app:abc-1", lifecycle: ok("absent") })).toStrictEqual({
      kind: "phantom",
      reason: "the desktop app holds no session app:abc-1",
      why: "workspace-gone",
    });
  });

  it("reads an app it could not reach as unknown, never as a phantom", () => {
    const unreachable = SessionHarnessErrors.unavailable({
      causeCode: "ECONNREFUSED",
      message: "the desktop app's socket did not answer",
      operation: "list",
    });
    expect(truthOfAppLifecycle({ handle: "app:abc-1", lifecycle: err(unreachable) })).toStrictEqual({
      kind: "unknown",
      reason: "the desktop app could not be read for app:abc-1: the desktop app's socket did not answer",
    });
  });
});
