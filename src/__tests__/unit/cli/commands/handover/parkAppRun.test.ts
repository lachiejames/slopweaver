/**
 * `handover park` for a seat the desktop app hosts, end to end over a real board, run journal and session ledger in a
 * throwaway home, with the app answered by a plain fake transport. The defect this holds down: an app-hosted seat
 * parking itself on another pull request's checks was sent to cmux's socket, which refuses any process cmux did not
 * start, and wrote nothing. The harness is the run's recorded one, never cmux by default, and the wake that brings the
 * seat back reseats it on the same harness.
 */
import { afterEach, describe, expect, it } from "vitest";
import { openAppParkHostOver } from "../../../../../cli/commands/handover/parkAppSeat.js";
import type { HandoverParkDeps } from "../../../../../cli/commands/handover/parkDeps.js";
import { runHandoverParkWith } from "../../../../../cli/commands/handover/parkRun.js";
import type { CmuxParkHostOpener } from "../../../../../cli/commands/handover/parkSeatHost.js";
import { wakeReseatArgv } from "../../../../../cli/commands/handover/wakeRun.js";
import { EXIT_ERROR, EXIT_OK } from "../../../../../cli/exitCodes.js";
import type { RunEvent } from "../../../../../handover/ledger.js";
import { appendRunEvent, readRunJournal } from "../../../../../handover/runStore.js";
import { err, ok, unwrap } from "../../../../../lib/result.js";
import type {
  AppHarnessRequest,
  AppHarnessResponse,
  AppSessionSnapshot,
} from "../../../../../sessionHarness/appProtocol.js";
import type { AppTransport } from "../../../../../sessionHarness/appSocketTransport.js";
import { appendSessionEvent } from "../../../../../sessions/sessionStore.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { recordingMonitorDeps } from "../../../../monitorDepsFixture.js";
import { home, openKeys, removeFixtureDirs, writeDoc } from "../session/closeDoneHarness.js";

afterEach(removeFixtureDirs);

const SLUG = "park-app";
const TREE = "/wt/park-app";
/** The desktop app's own id for the seat — what the app sets as `SLOPWEAVER_APP_SESSION_ID` on its model child. */
const APP_ID = "0b5e0b5e-0000-4000-8000-000000000001";
const VENDOR_ID = "c1a0de00-0000-4000-8000-000000000002";
const WAKE_ON = "acme/acme-admin#9";

/** The app seat as the app lists it. */
function snapshot({ state }: { state: AppSessionSnapshot["state"] }): AppSessionSnapshot {
  return {
    directory: TREE,
    handle: `app:${APP_ID}`,
    lastAgentText: "PR 9 is acme-admin's; waiting on its checks.",
    ledgerKey: SLUG,
    openedAtIso: "2026-12-04T15:00:00.000Z",
    sessionId: APP_ID,
    state,
    title: SLUG,
    vendor: "claude",
  };
}

/** A board doc, a run its seat holds, and the ledger row the app's spawn recorded for it. */
function seatedRun(): { readonly home: string; readonly runsDir: string } {
  const fixture = home();
  writeDoc({ handoverDir: fixture.handoverDir, lines: ["status: in-progress"], slug: SLUG });
  const runsDir = stateHomePaths({ home: fixture.home }).runs;
  const events: readonly RunEvent[] = [
    { atIso: "2026-12-04T15:00:00.000Z", branch: SLUG, docHash: "h", kind: "started" },
    {
      atIso: "2026-12-04T15:00:01.000Z",
      host: "claude-code",
      kind: "launched",
      pid: 4242,
      sessionId: VENDOR_ID,
      worktree: TREE,
    },
  ];
  for (const event of events) {
    appendRunEvent({ event, runsDir, slug: SLUG });
  }
  appendSessionEvent({
    event: {
      branch: SLUG,
      cwd: TREE,
      harness: "app",
      kind: "spawned",
      sessionId: APP_ID,
      sessionKey: SLUG,
      slug: SLUG,
      surfaceRef: `app:${APP_ID}`,
      tsIso: "2026-12-04T15:00:00.000Z",
      workspaceRef: `app:${APP_ID}`,
    },
    home: fixture.home,
  });
  return { home: fixture.home, runsDir };
}

/**
 * The app over one session in `state`, recording every request — and, at the moment a close arrives, which ledger rows
 * were still open, so a test can say the row was closed BEFORE the close that ends the calling process.
 */
function fakeApp({ home: stateHome, state }: { home: string; state: AppSessionSnapshot["state"] }): {
  readonly transport: AppTransport;
  readonly asked: AppHarnessRequest[];
  readonly openAtClose: (readonly string[])[];
} {
  const asked: AppHarnessRequest[] = [];
  const openAtClose: (readonly string[])[] = [];
  const transport: AppTransport = async ({ request }) => {
    asked.push(request);
    const answer: AppHarnessResponse | undefined = answerFor({ request, state });
    if (request.kind === "close") {
      openAtClose.push(openKeys({ home: stateHome }));
    }
    if (answer === undefined && request.kind === "session.origin") {
      return err({ code: "ORIGIN_REFUSED", kind: "refused", message: "the app does not host that vendor session" });
    }
    if (answer === undefined) {
      return err({ code: "BAD_REQUEST", kind: "refused", message: `no answer scripted for ${request.kind}` });
    }
    return ok(answer);
  };
  return { asked, openAtClose, transport };
}

/**
 * The one answer the fake app gives each request kind. It vouches only for the seat's real pair — its app id beside
 * the vendor session it runs — and answers anything else as the app does, with no `session-origin`.
 */
function answerFor({
  request,
  state,
}: {
  request: AppHarnessRequest;
  state: AppSessionSnapshot["state"];
}): AppHarnessResponse | undefined {
  if (request.kind === "list") {
    return { kind: "sessions", sessions: [snapshot({ state })] };
  }
  if (request.kind === "session.origin" && request.appSessionId === APP_ID && request.vendorSessionId === VENDOR_ID) {
    return { kind: "session-origin", session: snapshot({ state }) };
  }
  if (request.kind === "close") {
    return { forced: true, kind: "closed", session: snapshot({ state: "closed" }) };
  }
  return undefined;
}

/** The deps a park runs on here: the fake app, a cmux opener that only counts, and a foreign pull request's head. */
function parkDeps({
  env,
  transport,
  cmuxOpened,
}: {
  env: NodeJS.ProcessEnv;
  transport: AppTransport;
  cmuxOpened: string[];
}): HandoverParkDeps {
  const openCmuxHost: CmuxParkHostOpener = async () => {
    cmuxOpened.push("cmux");
    return err({ kind: "journal", message: "cmux was opened" });
  };
  return {
    env,
    monitorDeps: () => recordingMonitorDeps({ nowIso: "2026-12-04T15:30:00.000Z" }).deps,
    openAppHost: async ({ body, callerClaim }) =>
      openAppParkHostOver({ body, callerClaim, pause: async () => undefined, transport }),
    openCmuxHost,
    ownLandingDeps: () => ({
      readBranch: () => ok(SLUG),
      readOwnPullRequests: async () => ({ kind: "unread", why: "a wake on checks never reads it" }),
      readPrHead: async () => ok({ headRefName: "another-branch", state: "OPEN" }),
    }),
  };
}

/** `handover park park-app --wake-on-checks acme/acme-admin#9` under the fixture's home. */
function parkArgv({ stateHome }: { stateHome: string }): readonly string[] {
  return ["node", "cli", "handover", "park", SLUG, "--home", stateHome, "--wake-on-checks", WAKE_ON];
}

/** The run journal's event kinds. */
function journalKinds({ runsDir }: { runsDir: string }): readonly string[] {
  return unwrap(readRunJournal({ runsDir, slug: SLUG })).events.map((event) => event.kind);
}

describe("handover park on an app-hosted seat", () => {
  it("parks its own seat on another pull request's checks through the app, and the wake reseats it on the app", async () => {
    const fixture = seatedRun();
    const app = fakeApp({ home: fixture.home, state: "running" });
    const cmuxOpened: string[] = [];
    const env = { CLAUDE_CODE_SESSION_ID: VENDOR_ID, SLOPWEAVER_APP_SESSION_ID: APP_ID };

    const code = await runHandoverParkWith({
      argv: parkArgv({ stateHome: fixture.home }),
      deps: parkDeps({ cmuxOpened, env, transport: app.transport }),
    });

    expect(code).toBe(EXIT_OK);
    expect(cmuxOpened).toEqual([]);
    expect(app.asked.map((request) => request.kind)).toEqual(["session.origin", "list", "list", "list", "close"]);
    expect(app.asked.at(-1)).toEqual({ kind: "close", sessionId: APP_ID });
    // The seat's own close ends the calling process, so its ledger row was closed before the close was asked.
    expect(app.openAtClose).toEqual([[]]);
    const parked = unwrap(readRunJournal({ runsDir: fixture.runsDir, slug: SLUG })).events.at(-1)!;
    expect(parked).toMatchObject({
      kind: "parked",
      screenTail: "PR 9 is acme-admin's; waiting on its checks.",
      sessionId: VENDOR_ID,
      wake: { kind: "checks", number: 9, repo: "acme/acme-admin" },
      workspaceRef: `app:${APP_ID}`,
      worktree: TREE,
    });
    expect(unwrap(wakeReseatArgv({ home: fixture.home, slug: SLUG })).slice(-2)).toEqual(["--harness", "app"]);
  });

  it("refuses a foreign app seat the app reads mid-turn, writing and closing nothing and never opening cmux", async () => {
    const fixture = seatedRun();
    const app = fakeApp({ home: fixture.home, state: "running" });
    const cmuxOpened: string[] = [];

    const code = await runHandoverParkWith({
      argv: parkArgv({ stateHome: fixture.home }),
      deps: parkDeps({ cmuxOpened, env: {}, transport: app.transport }),
    });

    expect(code).toBe(EXIT_ERROR);
    expect(cmuxOpened).toEqual([]);
    expect(app.asked.map((request) => request.kind)).toEqual(["list", "list"]);
    expect(journalKinds({ runsDir: fixture.runsDir })).toEqual(["started", "launched"]);
    expect(openKeys({ home: fixture.home })).toEqual([SLUG]);
  });

  it("refuses a caller whose app claim names the running seat but the app will not vouch for, closing nothing", async () => {
    const fixture = seatedRun();
    const app = fakeApp({ home: fixture.home, state: "running" });
    const cmuxOpened: string[] = [];
    const spoofed = {
      CLAUDE_CODE_SESSION_ID: "c1a0de00-0000-4000-8000-0000000000ff",
      SLOPWEAVER_APP_SESSION_ID: APP_ID,
    };

    const code = await runHandoverParkWith({
      argv: parkArgv({ stateHome: fixture.home }),
      deps: parkDeps({ cmuxOpened, env: spoofed, transport: app.transport }),
    });

    expect(code).toBe(EXIT_ERROR);
    expect([cmuxOpened, app.asked.map((request) => request.kind)]).toEqual([[], ["session.origin"]]);
    expect(journalKinds({ runsDir: fixture.runsDir })).toEqual(["started", "launched"]);
    expect(openKeys({ home: fixture.home })).toEqual([SLUG]);
  });

  it("parks a foreign app seat at rest only once the app's two looks read it idle", async () => {
    const fixture = seatedRun();
    const app = fakeApp({ home: fixture.home, state: "idle" });
    const cmuxOpened: string[] = [];

    const code = await runHandoverParkWith({
      argv: parkArgv({ stateHome: fixture.home }),
      deps: parkDeps({ cmuxOpened, env: {}, transport: app.transport }),
    });

    expect(code).toBe(EXIT_OK);
    expect(cmuxOpened).toEqual([]);
    expect(app.asked.map((request) => request.kind)).toEqual(["list", "list", "list", "list", "list", "close"]);
    expect(journalKinds({ runsDir: fixture.runsDir })).toEqual(["started", "launched", "parked"]);
    expect(openKeys({ home: fixture.home })).toEqual([]);
  });

  it("goes through cmux for a run whose recorded seat is cmux's, even from an app-hosted caller", async () => {
    const fixture = seatedRun();
    appendSessionEvent({
      event: {
        branch: SLUG,
        cwd: TREE,
        kind: "spawned",
        sessionKey: SLUG,
        slug: SLUG,
        surfaceRef: "surface:3",
        tsIso: "2026-12-04T15:10:00.000Z",
        workspaceRef: "workspace:3",
      },
      home: fixture.home,
    });
    const app = fakeApp({ home: fixture.home, state: "running" });
    const cmuxOpened: string[] = [];
    const env = { CLAUDE_CODE_SESSION_ID: VENDOR_ID, SLOPWEAVER_APP_SESSION_ID: APP_ID };

    const code = await runHandoverParkWith({
      argv: parkArgv({ stateHome: fixture.home }),
      deps: parkDeps({ cmuxOpened, env, transport: app.transport }),
    });

    expect([code, cmuxOpened, app.asked]).toEqual([EXIT_ERROR, ["cmux"], []]);
  });
});
