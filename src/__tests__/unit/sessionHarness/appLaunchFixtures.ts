/*
 * The scripted app the launch tests run against: one prepared Codex session, the app's answers to each request kind,
 * and spawn effects that never need a worktree. Pure data and an in-memory transport; nothing here opens a socket.
 */
import { err, ok } from "#lib/result.js";
import type { AppLaunchDeps } from "../../../sessionHarness/appLaunch.js";
import type { AppHarnessRequest, AppHarnessResponse, AppSessionSnapshot } from "../../../sessionHarness/appProtocol.js";
import type { AppTransport } from "../../../sessionHarness/appSocketTransport.js";
import type { HarnessLaunchSpec } from "../../../sessionHarness/launch.js";
import { SPEC } from "./recordingLedgerFixtures.js";

/** The launch spec of a Codex seat on its routed plan home. */
export const CODEX_SPEC: HarnessLaunchSpec = {
  ...SPEC,
  codexHome: "/home/codex-plan-1",
  host: "codex",
  model: "gpt-5",
};

/** The session the scripted app prepares. */
const SNAPSHOT: AppSessionSnapshot = {
  directory: "/work/tree-7",
  handle: "app:0b5e",
  ledgerKey: "a-doc",
  openedAtIso: "2026-11-09T01:00:00.000Z",
  sessionId: "0b5e",
  state: "idle",
  title: "a-doc",
  vendor: "codex",
};

/** The app's answer to a ping, naming the Codex binary its sessions run. */
export const PONG: AppHarnessResponse = {
  appPid: 4242,
  codexPath: "/Applications/Slopweaver.app/codex",
  instanceId: "instance-a",
  kind: "pong",
  startedAtIso: "2026-11-09T00:00:00.000Z",
};

/**
 * A transport answering each request kind from a table, recording the order it was asked in. A ping is answered with
 * {@link PONG} unless the table answers it.
 *
 * @param answers the app's answer to each request kind it is scripted for; any other kind is refused
 * @returns the transport, and the requests it was asked in order
 */
export function scripted({ answers }: { answers: Partial<Record<AppHarnessRequest["kind"], AppHarnessResponse>> }): {
  transport: AppTransport;
  asked: AppHarnessRequest[];
} {
  const asked: AppHarnessRequest[] = [];
  const table: Partial<Record<AppHarnessRequest["kind"], AppHarnessResponse>> = { ping: PONG, ...answers };
  const transport: AppTransport = async ({ request }) => {
    asked.push(request);
    const answer = table[request.kind];
    if (answer === undefined) {
      return err({ code: "OPERATION_FAILED", kind: "refused", message: `no answer scripted for ${request.kind}` });
    }
    return ok(answer);
  };
  return { asked, transport };
}

/** The app's answer to `launch.prepare`: {@link SNAPSHOT}, under its one launch token. */
export const PREPARED: AppHarnessResponse = { kind: "prepared", launchToken: "token-1", session: SNAPSHOT };

/** The app's answer to `launch.deliver`: the session, now running. */
export const DELIVERED: AppHarnessResponse = { kind: "delivered", session: { ...SNAPSHOT, state: "running" } };

/** Spawn effects for a session whose worktree already exists and whose door and credential gate pass. */
export const NO_WORKTREE: AppLaunchDeps = {
  codexBrowserDoorAt: () => () => ok(undefined),
  ensureWorktree: (): never => {
    throw new Error("the worktree exists");
  },
  gateClaudeCredential: async ({ plan }) => ok({ ...plan, credentialStoreDir: "/home/claude-plan-2" }),
  resolvePluginDir: () => undefined,
};
