/**
 * The turn lane's truth check asks each recorded session of the harness its record names, and only that one: an app
 * session's lifecycle by its app id, a cmux workspace's liveness by its workspace id. Two plain readers that record
 * what they were asked stand in for the app and cmux; nothing here opens a socket.
 */
import { describe, expect, it } from "vitest";

import {
  type AppLifecycleRead,
  visibleSessionTruthCheckOver,
} from "../../../../../cli/commands/turn/turnSessionHost.js";
import type { WorkspaceLivenessCheck } from "../../../../../cmux/liveness.js";
import { ok } from "../../../../../lib/result.js";
import type { FreshVisibleSessionRef } from "../../../../../live/turn/tier.js";

const APP_SESSION: FreshVisibleSessionRef = {
  endpointHandle: "app:abc-1",
  endpointId: "abc-1",
  handle: "app:abc-1",
  harness: "app",
  host: "claude-code",
  sessionId: "abc-1",
};

const CMUX_SESSION: FreshVisibleSessionRef = {
  endpointHandle: "surface:3",
  endpointId: "id-surface-3",
  handle: "workspace:3",
  harness: "cmux",
  host: "claude-code",
  sessionId: "id-workspace-3",
};

/** Readers that record every id they were asked about, the app's answering `lifecycle` and cmux's a live host. */
function recordingReaders({ lifecycle }: { lifecycle: "running" | "absent" }): {
  appLifecycle: AppLifecycleRead;
  cmuxLiveness: WorkspaceLivenessCheck;
  asked: string[];
} {
  const asked: string[] = [];
  return {
    appLifecycle: async ({ sessionId }) => {
      asked.push(`app ${sessionId}`);
      return ok(lifecycle);
    },
    asked,
    cmuxLiveness: async ({ workspaceId }) => {
      asked.push(`cmux ${workspaceId}`);
      return { kind: "alive", pid: 4242, process: "claude", workspaceId };
    },
  };
}

describe("visibleSessionTruthCheckOver", () => {
  it("asks the app, by its own id, about an app session and never cmux", async () => {
    const readers = recordingReaders({ lifecycle: "absent" });
    const truth = await visibleSessionTruthCheckOver(readers)({ session: APP_SESSION });
    expect(truth).toStrictEqual({
      kind: "phantom",
      reason: "the desktop app holds no session app:abc-1",
      why: "workspace-gone",
    });
    expect(readers.asked).toEqual(["app abc-1"]);
  });

  it("asks cmux, by the workspace id, about a cmux session and never the app", async () => {
    const readers = recordingReaders({ lifecycle: "running" });
    const truth = await visibleSessionTruthCheckOver(readers)({ session: CMUX_SESSION });
    expect(truth).toStrictEqual({ kind: "alive" });
    expect(readers.asked).toEqual(["cmux id-workspace-3"]);
  });
});
