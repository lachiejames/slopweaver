/**
 * `launchFreshVisibleSession` — the turn lane's one launch, through the harness's launcher, with the caller's
 * record written at the prepared address before the pickup is sent — and the witness lane's two cmux halves
 * (`bootCmuxWorkspaceSession`/`deliverCmuxWorkspacePickup`). Same fake discipline as `cmux/spawn/fakeClient.ts`: no
 * real cmux or app, no mocking framework, just recording fakes over the exact `CmuxClient` and `SessionLauncher`
 * shapes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { CmuxClient } from "../../../../cmux/client.js";
import { CmuxErrors } from "../../../../cmux/errors.js";
import type { VisibleSessionPlan } from "../../../../cmux/plan.js";
import { type CmuxRenderGrid, parseRenderGrid } from "../../../../cmux/renderGrid.js";
import type { SpawnDeps } from "../../../../cmux/spawn.js";
import { err, ok, unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  bootCmuxWorkspaceSession,
  deliverCmuxWorkspacePickup,
  freshSessionRefOf,
  launchFreshVisibleSession,
} from "../../../../live/turn/freshSession.js";
import type { FreshVisibleSessionRef } from "../../../../live/turn/tier.js";
import { SessionHarnessErrors } from "../../../../sessionHarness/errors.js";
import type { HarnessPreparedAddress, SessionLauncher } from "../../../../sessionHarness/launch.js";

const PLAN: VisibleSessionPlan = {
  baseBranch: undefined,
  branch: "ask-c1-2-2",
  cwd: "/tmp/ask-worktree",
  driver: "claude",
  host: "claude-code",
  model: undefined,
  pickupCommand: "Read the brief at /tmp/brief.json and answer it.",
  repoRoot: "/tmp/repo",
  respondingToHandle: "@asker",
  sessionName: "ask-c1-2",
  spawnedAt: "2026-08-17T00:00:00.000Z",
  template: "bot",
  workspaceName: "ask-c1-2-2",
  workspaceTitle: "what is the staging pool doing",
  worktreeExists: true,
};

/** The REAL frozen capture of a typed composer (`fixtures/composer/typed.json`), parsed by the real parser. */
const TYPED_GRID: CmuxRenderGrid = unwrap(
  parseRenderGrid({
    value: JSON.parse(
      readFileSync(join(import.meta.dirname, "../../../fixtures/composer/typed.json"), "utf8"),
    ) as unknown,
  }),
);

const CREATED = {
  surfaceId: "id-surface-1",
  surfaceRef: "surface:1",
  workspaceId: "id-workspace-1",
  workspaceRef: "workspace:1",
} as const;

/** A fake client answering `readScreen` from a scripted sequence and recording every sent line. */
function fakeClient({ screens }: { screens: readonly string[] }): { sent: string[]; client: CmuxClient } {
  const sent: string[] = [];
  let screenCall = 0;
  return {
    client: {
      close: () => undefined,
      closeWorkspace: () => Promise.resolve(ok(undefined)),
      createWorkspace: () => Promise.resolve(ok({ ...CREATED })),
      identify: () =>
        Promise.resolve(
          ok({ surfaceId: undefined, surfaceRef: undefined, workspaceId: undefined, workspaceRef: undefined }),
        ),
      interruptTurn: () => Promise.resolve(ok(undefined)),
      listWorkspaces: () => Promise.resolve(ok([])),
      pinWorkspace: () => Promise.resolve(ok(undefined)),
      processTree: () => Promise.resolve(ok([])),
      workspaceTop: () => Promise.resolve(ok({ surfaces: 1, trees: [], ttys: [], unattributedTtyPids: [] })),
      readResumeBinding: () => Promise.resolve(ok(undefined)),
      readScreen: () => {
        const screen = screens[Math.min(screenCall, screens.length - 1)]!;
        screenCall += 1;
        return Promise.resolve(ok(screen));
      },
      readScreenGrid: () => Promise.resolve(ok({ columns: 0, cursor: undefined, rows: 0, spans: [], styles: [] })),
      renameWorkspace: () => Promise.resolve(ok(undefined)),
      resolveWorkspace: () =>
        Promise.resolve(
          err(CmuxErrors.callFailed({ cmuxCode: "not_found", message: "not used here", method: "workspace.list" })),
        ),
      sendLine: ({ text }) => {
        sent.push(text);
        return Promise.resolve(ok(undefined));
      },
      submitComposer: () => Promise.resolve(ok(undefined)),
      unpinWorkspace: () => Promise.resolve(ok(undefined)),
      listWorkspacesStrict: () => Promise.resolve(ok([])),
      topologyStrict: () => Promise.resolve(ok({ surfacePids: [], workspaceRefs: [] })),
      workspaceSurface: () =>
        Promise.resolve(
          err(CmuxErrors.callFailed({ cmuxCode: "not_found", message: "not used here", method: "pane.list" })),
        ),
    },
    sent,
  };
}

/** Deps around one fake client, with no event stream — so the screen is the only witness. */
function depsOver({ client }: { client: CmuxClient }): SpawnDeps {
  return {
    client,
    close: () => undefined,
    ensureWorktree: () => undefined,
    // The credential gate is not this suite's subject: every plan passes through unchanged.
    gateCredentialStore: ({ plan }) => Promise.resolve(ok(plan)),
    // Nor is the Codex browser door: every seat passes it.
    gateCodexBrowserSurface: () => ok(undefined),
    // Nor is the create lock: every create holds it unopposed.
    holdWorkspaceCreate: () => ok({ claimed: new Set<string>(), release: () => undefined }),
    observedEvents: () => [],
    resolvePluginDir: () => "/repo/slopweaver",
    // The opening sidebar publish is not this suite's subject; it answers success and records nothing.
    sidebarCli: { run: () => ok("") },
    wait: () => Promise.resolve(),
    // The boot witness alone decides, as before a `claude` boot was judged on its composer (`cmux/spawn/harness.ts`).
    witnessClaudeBoot: ({ bootWitnessed }) =>
      Promise.resolve(bootWitnessed ? { kind: "unwitnessed" } : { kind: "failed", reason: "never-read" }),
  };
}

/** A fake that boots cleanly and shows the pickup command landing. */
function bootedClient(): { sent: string[]; client: CmuxClient } {
  return fakeClient({
    screens: ["$ ", "Claude Code v2.1.231 booting…", `Claude Code v2.1.231 booting…\n> ${PLAN.pickupCommand}`],
  });
}

/** Where a fake launcher says it prepared the session — an app session, where id and endpoint coincide. */
const APP_ADDRESS: HarnessPreparedAddress = {
  endpointHandle: "app:abc-1",
  endpointId: "abc-1",
  handle: "app:abc-1",
  sessionId: "abc-1",
};

/**
 * A fake launcher that prepares at {@link APP_ADDRESS}, runs the resolver there, and — only when it answered —
 * "sends" its text; every step lands in `steps`, so the order is the assertion.
 */
function fakeLauncher({ steps }: { steps: string[] }): SessionLauncher {
  const open: SessionLauncher["open"] = ({ resolveInitialMessage }) => {
    steps.push("prepared");
    const resolved = resolveInitialMessage!({ address: APP_ADDRESS });
    if (resolved.isErr()) {
      steps.push("aborted");
      return Promise.resolve(
        err(SessionHarnessErrors.launchFailed({ message: `nothing was sent: ${resolved.error}`, operation: "open" })),
      );
    }
    steps.push(`sent: ${resolved.value.text}`);
    return Promise.resolve(
      ok({
        ...APP_ADDRESS,
        bootEvidence: { by: "screen", confirmed: true },
        delivery: { kind: "unwitnessed" },
        initialMessage: resolved.value.text,
      }),
    );
  };
  return { open, resume: open };
}

/** The locator every launch through {@link fakeLauncher} records, from {@link PLAN}. */
const APP_SESSION: FreshVisibleSessionRef = {
  cwd: PLAN.cwd,
  endpointHandle: "app:abc-1",
  endpointId: "abc-1",
  handle: "app:abc-1",
  harness: "app",
  host: "claude-code",
  sessionId: "abc-1",
  sessionName: PLAN.sessionName,
};

describe("launchFreshVisibleSession", () => {
  it("writes the record at the prepared address BEFORE the pickup is sent, and reports the session it names", async () => {
    const steps: string[] = [];

    const outcome = await launchFreshVisibleSession({
      beforeDelivery: ({ session }) => {
        steps.push(`recorded ${session.handle}`);
        return ok(undefined);
      },
      harness: "app",
      launcher: fakeLauncher({ steps }),
      plan: PLAN,
    });

    expect(steps).toEqual(["prepared", "recorded app:abc-1", `sent: ${PLAN.pickupCommand}`]);
    // `cwd` rides along on the ref: a reader hunting a dispatched session on the machine looks for a
    // directory, and an ask session boots into the DISPATCHER'S checkout rather than one named after the ask.
    expect(unwrap(outcome)).toEqual({ delivery: { kind: "unwitnessed" }, session: APP_SESSION });
  });

  it("sends nothing when the record cannot be written, and says how far the launch got", async () => {
    const steps: string[] = [];

    const outcome = await launchFreshVisibleSession({
      beforeDelivery: () => err("the disk is full"),
      harness: "app",
      launcher: fakeLauncher({ steps }),
      plan: PLAN,
    });

    expect(steps).toEqual(["prepared", "aborted"]);
    expect(unwrapErr(outcome)).toEqual({
      failure: SessionHarnessErrors.launchFailed({ message: "nothing was sent: the disk is full", operation: "open" }),
      prepared: APP_SESSION,
      recorded: false,
    });
  });

  it("names the cmux arm's workspace and surface in the harness's own vocabulary", () => {
    const session = freshSessionRefOf({
      address: { endpointHandle: "surface:1", endpointId: "id-surface-1", handle: "workspace:1", sessionId: "id-ws-1" },
      harness: "cmux",
      plan: { cwd: "/tmp/acme", host: "codex", sessionName: undefined },
    });

    expect(session).toEqual({
      cwd: "/tmp/acme",
      endpointHandle: "surface:1",
      endpointId: "id-surface-1",
      handle: "workspace:1",
      harness: "cmux",
      host: "codex",
      sessionId: "id-ws-1",
      sessionName: undefined,
    });
  });
});

describe("bootCmuxWorkspaceSession", () => {
  it("reports the opened workspace once boot alone is confirmed", async () => {
    const outcome = await bootCmuxWorkspaceSession({ deps: depsOver({ client: bootedClient().client }), plan: PLAN });

    expect(outcome).toEqual({
      session: { cwd: PLAN.cwd, host: "claude-code", sessionName: PLAN.sessionName, ...CREATED },
    });
  });

  it("never sends the pickup command itself — that is deliverCmuxWorkspacePickup's job", async () => {
    const { client, sent } = fakeClient({ screens: ["$ ", "Claude Code v2.1.231 booting…"] });

    await bootCmuxWorkspaceSession({ deps: depsOver({ client }), plan: PLAN });

    expect(sent.includes(PLAN.pickupCommand)).toBe(false);
  });

  it("carries the spawn primitive's own failure reason through, unaltered", async () => {
    const { client } = fakeClient({ screens: ["$ ", "$ "] });

    const outcome = await bootCmuxWorkspaceSession({ deps: depsOver({ client }), plan: PLAN });

    // A claude boot nothing witnessed is closed and tried once more, so the refusal names both attempts.
    expect(outcome).toEqual({
      reason:
        "claude failed to boot twice — workspace:1: the surface never read, and nothing else vouched for the boot, and it was closed; then workspace:1: the surface never read, and nothing else vouched for the boot, and it was closed — so no seat stands for this spawn; run the same command again once the machine has headroom",
    });
  });
});

describe("deliverCmuxWorkspacePickup", () => {
  const SESSION = { host: "claude-code" as const, ...CREATED };

  it("confirms the pickup command landed on an already-booted surface", async () => {
    const { client } = fakeClient({ screens: [`Claude Code v2.1.231 booting…\n> ${PLAN.pickupCommand}`] });

    const outcome = await deliverCmuxWorkspacePickup({ deps: depsOver({ client }), plan: PLAN, session: SESSION });

    expect(outcome).toEqual(ok({ kind: "witnessed", witness: { by: "screen", confirmed: true } }));
  });

  // The distinction the whole `dispatch-unwitnessed` state rests on: an unseen pickup is an OK result whose
  // delivery is `unwitnessed`, never an error. A caller that read this as `err` recorded a live worker dead.
  it("reports an unseen pickup as an unwitnessed DELIVERY, not as a failure", async () => {
    const { client } = fakeClient({ screens: ["Claude Code booting…"] });

    const outcome = await deliverCmuxWorkspacePickup({ deps: depsOver({ client }), plan: PLAN, session: SESSION });

    expect(outcome).toEqual(ok({ kind: "unwitnessed" }));
  });

  it("sends the pickup command exactly ONCE even when nothing witnesses it", async () => {
    const { client, sent } = fakeClient({ screens: ["Claude Code booting…"] });

    await deliverCmuxWorkspacePickup({ deps: depsOver({ client }), plan: PLAN, session: SESSION });

    expect(sent.filter((line) => line === PLAN.pickupCommand).length).toBe(1);
  });

  // Measured: three spawned seats sat seventy minutes with the pickup typed in the box. A worker whose line
  // never left the composer is running nothing, so the dispatch is a failure naming the workspace — never the
  // ambiguous `unwitnessed` a queued line earns.
  it("passes through the refusal for a pickup still TYPED in the composer after its Enter budget", async () => {
    const { client } = fakeClient({ screens: ["Claude Code booting…"] });
    const stranded: CmuxClient = {
      ...client,
      readScreenGrid: () => Promise.resolve(ok(TYPED_GRID)),
    };

    const outcome = await deliverCmuxWorkspacePickup({
      deps: depsOver({ client: stranded }),
      plan: PLAN,
      session: SESSION,
    });

    expect(outcome).toEqual(
      err({
        reason:
          "the pickup is still TYPED, unsubmitted in workspace:1's composer — 4 Enters were pressed with nothing " +
          "re-typed, and the line was not seen to leave it — so the seat is running nothing; press it through " +
          "with `slopweaver cmux submit --workspace workspace:1` and read the screen, never re-send the line " +
          "(composer: approved, land it)",
        strandedInComposer: true,
      }),
    );
  });

  it("reports the reason the client REFUSED to send, which is a real failure", async () => {
    const { client } = fakeClient({ screens: ["Claude Code booting…"] });
    const refusing: CmuxClient = {
      ...client,
      sendLine: () =>
        Promise.resolve(
          err(
            CmuxErrors.callFailed({
              cmuxCode: "internal_error",
              message: "socket closed",
              method: "surface.send_text",
            }),
          ),
        ),
    };

    const outcome = await deliverCmuxWorkspacePickup({
      deps: depsOver({ client: refusing }),
      plan: PLAN,
      session: SESSION,
    });

    expect(outcome).toEqual(
      err({
        reason: "the pickup command could not be sent: cmux surface.send_text failed (internal_error): socket closed",
      }),
    );
  });
});
