/*
 * Which act a spawn calls when its slug holds an open app session, and how the recorded launch of that session is read
 * from the app before the Codex seat is routed.
 *
 * The headline case is the one main got wrong: a run journal holding only a `dispatched` line reads phase `closed`,
 * so the journal alone picks `open` — and the app then opened a NEW card beside the session the ledger still held
 * open. The row now selects `resume`, while the pickup line stays the journal's `handover start`.
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { err, ok, type Result, unwrap, unwrapErr } from "#lib/result.js";
import { launchOperationForRun, resolveSpawnPickupCommand } from "../../../cmux/pickupCommand.js";
import type { RunEvent } from "../../../handover/ledger.js";
import {
  appReseatDisposition,
  continuedAppSession,
  continuingSessionOf,
  inspectRecordedLaunch,
  lastAppSession,
  launchActForSpawn,
  recordedSpawnHarness,
} from "../../../sessionHarness/appContinuation.js";
import type {
  AppHarnessRequest,
  AppHarnessResponse,
  AppLaunchSpec,
  AppSessionSnapshot,
} from "../../../sessionHarness/appProtocol.js";
import type { AppTransport, AppTransportFailure } from "../../../sessionHarness/appSocketTransport.js";
import { SessionHarnessErrors } from "../../../sessionHarness/errors.js";
import { appendSessionEvent, sessionLogPath } from "../../../sessions/sessionStore.js";
import { WAIT_RULE_INSTRUCTION } from "../../../transcripts/spawnPickupLine.js";

/** A journal a spawn dispatched into and whose `handover start` never ran. */
const DISPATCH_ONLY: readonly RunEvent[] = [
  { atIso: "2026-11-20T03:14:00.000Z", by: "cmux spawn", kind: "dispatched", target: "workspace:9" },
];

const RECORDED: AppLaunchSpec = {
  codexHome: "/home/acme/.codex-two",
  directory: "/work/tree-7",
  judgedInstanceId: "instance-a",
  ledgerKey: "a-doc",
  title: "a-doc",
  vendor: "codex",
};

/** One session as the app's list shows it, in the state a case names. */
function appSnapshot({
  sessionId,
  state,
}: {
  sessionId: string;
  state: AppSessionSnapshot["state"];
}): AppSessionSnapshot {
  return {
    directory: "/work/tree-7",
    handle: `app:${sessionId}`,
    ledgerKey: "a-doc",
    openedAtIso: "2026-12-04T16:00:00.000Z",
    sessionId,
    state,
    title: "a-doc",
    vendor: "claude",
  };
}

/** A transport answering every request with one scripted result, recording what it was asked. */
function answering({ answer }: { answer: Result<AppHarnessResponse, AppTransportFailure> }): {
  transport: AppTransport;
  asked: AppHarnessRequest[];
} {
  const asked: AppHarnessRequest[] = [];
  const transport: AppTransport = async ({ request }) => {
    asked.push(request);
    return answer;
  };
  return { asked, transport };
}

describe("launchActForSpawn", () => {
  it("resumes the open app session over a dispatch-only journal, while the pickup line still says handover start", () => {
    const journalOperation = launchOperationForRun({ runEvents: DISPATCH_ONLY });
    expect(journalOperation).toBe("open");
    expect(launchActForSpawn({ continuingSessionId: "0b5e", harness: "app", journalOperation })).toBe("resume");
    expect(
      resolveSpawnPickupCommand({
        docAnchor: undefined,
        docPath: "/docs/a-doc.md",
        location: {},
        runEvents: DISPATCH_ONLY,
        slug: "a-doc",
      }),
    ).toBe(
      "Read /docs/a-doc.md end to end, then run: slopweaver handover start a-doc, then execute the doc. It is complete; " +
        `do not re-plan or ask what it covers. ${WAIT_RULE_INSTRUCTION}`,
    );
  });

  it("opens a new session when the slug holds no open app row", () => {
    const journalOperation = launchOperationForRun({ runEvents: DISPATCH_ONLY });
    expect(launchActForSpawn({ continuingSessionId: undefined, harness: "app", journalOperation })).toBe("open");
  });

  it("keeps the journal's act on a cmux spawn even when an app session id is handed to it", () => {
    expect(launchActForSpawn({ continuingSessionId: "0b5e", harness: "cmux", journalOperation: "open" })).toBe("open");
  });

  it("keeps a journal resume on an app spawn with no row", () => {
    expect(launchActForSpawn({ continuingSessionId: undefined, harness: "app", journalOperation: "resume" })).toBe(
      "resume",
    );
  });
});

describe("continuingSessionOf", () => {
  it("names the session a resume plan continues", () => {
    expect(continuingSessionOf({ continuation: { kind: "resume", sessionId: "0b5e" } })).toBe("0b5e");
  });

  it("names none for a fresh plan, whose previous session is not continued", () => {
    const continuation = {
      kind: "fresh",
      previousCodexHome: "/home/acme/.codex-two",
      previousSessionId: "0b5e",
      reason: "codex-two is paused: owner hold",
    } as const;
    expect(continuingSessionOf({ continuation })).toBe(undefined);
  });

  it("names none when nothing continues", () => {
    expect(continuingSessionOf({ continuation: { kind: "none" } })).toBe(undefined);
  });
});

describe("inspectRecordedLaunch", () => {
  it("asks launch.inspect for the exact session and returns the recorded spec with its CODEX_HOME", async () => {
    const answer: AppHarnessResponse = { kind: "launch-spec", sessionId: "0b5e", spec: RECORDED };
    const { asked, transport } = answering({ answer: ok(answer) });
    const read = await inspectRecordedLaunch({ sessionId: "0b5e", transport });
    expect(asked).toEqual([{ kind: "launch.inspect", sessionId: "0b5e" }]);
    expect(unwrap(read)).toEqual({ kind: "found", spec: RECORDED });
  });

  it("reads the app's exact SESSION_NOT_FOUND as nothing to resume, carrying the app's words", async () => {
    const { transport } = answering({
      answer: err({
        code: "SESSION_NOT_FOUND",
        kind: "refused",
        message: "session 0b5e was stopped from its card or a close, so its launch is not offered for a resume",
      }),
    });
    const read = await inspectRecordedLaunch({ sessionId: "0b5e", transport });
    expect(unwrap(read)).toEqual({
      kind: "not-found",
      why: "session 0b5e was stopped from its card or a close, so its launch is not offered for a resume",
    });
  });

  it("fails, never opening fresh, when the app refuses the inspection for any other reason", async () => {
    const { transport } = answering({
      answer: err({
        code: "OPERATION_FAILED",
        kind: "refused",
        message: "the recovery journal has lines no row decodes from (3)",
      }),
    });
    const failure = unwrapErr(await inspectRecordedLaunch({ sessionId: "0b5e", transport }));
    expect(failure.code).toBe("SESSION_LAUNCH_FAILED");
    expect(failure.message).toBe(
      "app harness: could not read the launch app session 0b5e was opened with, so it is not resumed — the recovery journal has lines no row decodes from (3)",
    );
  });

  it("fails, never opening fresh, when the app cannot be reached", async () => {
    const { transport } = answering({
      answer: err({ causeCode: "ECONNREFUSED", kind: "unreachable", message: "open the app" }),
    });
    const failure = unwrapErr(await inspectRecordedLaunch({ sessionId: "0b5e", transport }));
    expect(failure.message).toBe(
      "app harness: could not read the launch app session 0b5e was opened with, so it is not resumed — open the app",
    );
  });

  it("fails when the app answers with another kind", async () => {
    const answer: AppHarnessResponse = { kind: "aborted" };
    const { transport } = answering({ answer: ok(answer) });
    const failure = unwrapErr(await inspectRecordedLaunch({ sessionId: "0b5e", transport }));
    expect(failure.message).toBe(
      "app harness: could not read the launch app session 0b5e was opened with, so it is not resumed — the app answered launch.inspect with aborted",
    );
  });

  it("fails when the app answers for another session", async () => {
    const answer: AppHarnessResponse = { kind: "launch-spec", sessionId: "9f00", spec: RECORDED };
    const { transport } = answering({ answer: ok(answer) });
    const failure = unwrapErr(await inspectRecordedLaunch({ sessionId: "0b5e", transport }));
    expect(failure.message).toBe(
      "app harness: could not read the launch app session 0b5e was opened with, so it is not resumed — the app answered launch.inspect with session 9f00",
    );
  });
});

describe("appReseatDisposition", () => {
  it.each(["closed", "failed"] as const)(
    "opens fresh past a recorded session the app lists %s, since the app resumes no session it still hosts",
    (state) => {
      const listed = ok([appSnapshot({ sessionId: "0b5e", state }), appSnapshot({ sessionId: "9f00", state: "idle" })]);
      expect(appReseatDisposition({ listed, sessionId: "0b5e", slug: "a-doc" })).toEqual({ kind: "fresh" });
    },
  );

  it("asks the recovery journal about a recorded session this run of the app does not list", () => {
    const listed = ok([appSnapshot({ sessionId: "9f00", state: "running" })]);
    expect(appReseatDisposition({ listed, sessionId: "0b5e", slug: "a-doc" })).toEqual({ kind: "inspect" });
  });

  it.each(["starting", "idle", "running", "stopping"] as const)(
    "refuses to reseat a recorded session still %s, naming that exact state",
    (state) => {
      const listed = ok([appSnapshot({ sessionId: "0b5e", state })]);
      expect(appReseatDisposition({ listed, sessionId: "0b5e", slug: "a-doc" })).toEqual({
        kind: "refused",
        why:
          `app session 0b5e for a-doc is ${state}, so it is still the seat and is not reseated — ` +
          "message it (slopweaver cmux send app:0b5e --harness app), or park it before a reseat",
      });
    },
  );

  it("refuses when the app's list could not be read, since nothing says the session is gone", () => {
    const failure = SessionHarnessErrors.unavailable({
      causeCode: "ENOENT",
      message: "open the app",
      operation: "list",
    });
    expect(appReseatDisposition({ listed: err(failure), sessionId: "0b5e", slug: "a-doc" })).toEqual({
      kind: "refused",
      why: `could not read whether app session 0b5e for a-doc is still running (${failure.message}), so it is not reseated`,
    });
  });
});

describe("lastAppSession", () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });
  const freshHome = (): string => {
    const home = mkdtempSync(join(tmpdir(), "last-app-"));
    homes.push(home);
    return home;
  };

  it("names no session when the home has never tracked one", () => {
    expect(unwrap(lastAppSession({ home: freshHome(), slug: "a-doc" }))).toBe(undefined);
  });

  it("refuses a ledger that exists and will not read, rather than reading it as empty", () => {
    const home = freshHome();
    mkdirSync(sessionLogPath({ home }), { recursive: true });
    const refusal = unwrapErr(lastAppSession({ home, slug: "a-doc" }));
    expect(refusal).toHaveLength(1);
    expect(refusal[0]).toContain("so whether a-doc's last app session still runs is unknown");
    expect(refusal[0]).toContain("EISDIR");
  });
});

describe("continuedAppSession", () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });
  const freshHome = (): string => {
    const home = mkdtempSync(join(tmpdir(), "continued-app-"));
    homes.push(home);
    return home;
  };

  it("names no session when the home has never tracked one", () => {
    expect(unwrap(continuedAppSession({ home: freshHome(), slug: "a-doc" }))).toBe(undefined);
  });

  it("names the slug's open app row from a ledger that reads", () => {
    const home = freshHome();
    appendSessionEvent({
      event: {
        branch: "a-doc",
        cwd: "/tmp/wt-1",
        harness: "app",
        kind: "spawned",
        sessionId: "id-1",
        sessionKey: "a-doc",
        slug: "a-doc",
        surfaceRef: "surface:1",
        tsIso: "2026-11-10T01:00:00.000Z",
        workspaceRef: "app:1",
      },
      home,
    });
    expect(unwrap(continuedAppSession({ home, slug: "a-doc" }))).toBe("id-1");
  });

  it("refuses a ledger that exists and will not read, rather than opening a fresh card beside the transcript", () => {
    const home = freshHome();
    mkdirSync(sessionLogPath({ home }), { recursive: true });
    const refusal = unwrapErr(continuedAppSession({ home, slug: "a-doc" }));
    expect(refusal).toHaveLength(1);
    expect(refusal[0]).toContain("so whether a-doc has an app session to continue is unknown");
    expect(refusal[0]).toContain("EISDIR");
  });
});

describe("recordedSpawnHarness", () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });
  const freshHome = (): string => {
    const home = mkdtempSync(join(tmpdir(), "spawn-harness-"));
    homes.push(home);
    return home;
  };
  const homeWithRow = ({ harness }: { harness: "app" | "cmux" }): string => {
    const home = freshHome();
    appendSessionEvent({
      event: {
        branch: "a-doc",
        cwd: "/tmp/wt-1",
        harness,
        kind: "spawned",
        sessionId: "id-1",
        sessionKey: "a-doc",
        slug: "a-doc",
        surfaceRef: "surface:1",
        tsIso: "2026-11-10T01:00:00.000Z",
        workspaceRef: "workspace:1",
      },
      home,
    });
    return home;
  };

  it("keeps a run already seated on cmux on cmux when --harness is omitted, never the app default", () => {
    const home = homeWithRow({ harness: "cmux" });
    expect(unwrap(recordedSpawnHarness({ home, named: undefined, slug: "a-doc" }))).toBe("cmux");
  });

  it("keeps a run seated on the app on the app", () => {
    const home = homeWithRow({ harness: "app" });
    expect(unwrap(recordedSpawnHarness({ home, named: undefined, slug: "a-doc" }))).toBe("app");
  });

  it("opens a brand-new run, one no row names, in the app", () => {
    const home = homeWithRow({ harness: "cmux" });
    expect(unwrap(recordedSpawnHarness({ home, named: undefined, slug: "b-doc" }))).toBe("app");
  });

  it("takes a named --harness that matches the open row's", () => {
    const home = homeWithRow({ harness: "cmux" });
    expect(unwrap(recordedSpawnHarness({ home, named: "cmux", slug: "a-doc" }))).toBe("cmux");
  });

  it("takes a named --harness for a run no row names, the app default notwithstanding", () => {
    const home = homeWithRow({ harness: "app" });
    expect(unwrap(recordedSpawnHarness({ home, named: "cmux", slug: "b-doc" }))).toBe("cmux");
  });

  it("takes a named --harness over a different harness once the newest row is closed, the move's second step", () => {
    const home = homeWithRow({ harness: "cmux" });
    appendSessionEvent({
      event: { kind: "closed", sessionId: "id-1", sessionKey: "a-doc", tsIso: "2026-11-10T02:00:00.000Z" },
      home,
    });
    expect(unwrap(recordedSpawnHarness({ home, named: "app", slug: "a-doc" }))).toBe("app");
  });

  it("refuses a named --harness that differs from an open row's, which would seat the run twice", () => {
    const home = homeWithRow({ harness: "cmux" });
    expect(unwrapErr(recordedSpawnHarness({ home, named: "app", slug: "a-doc" }))).toEqual([
      "a-doc's newest session row is open on cmux, so --harness app would seat the run a second time beside it. " +
        "Close that seat first (`slopweaver cmux close workspace:1 --harness cmux`), then spawn on app. " +
        "There is no override: moving a run is those two steps",
    ]);
  });

  it("refuses a named --harness over a ledger that will not read, as an omitted one does", () => {
    const home = freshHome();
    mkdirSync(sessionLogPath({ home }), { recursive: true });
    const refusal = unwrapErr(recordedSpawnHarness({ home, named: "app", slug: "a-doc" }));
    expect(refusal).toHaveLength(1);
    expect(refusal[0]).toContain("so which harness a-doc was seated on is unknown");
  });

  it("refuses over a row torn before its slug, rather than reading the run as new and opening it in the app", () => {
    const home = freshHome();
    mkdirSync(join(sessionLogPath({ home }), ".."), { recursive: true });
    appendFileSync(sessionLogPath({ home }), '{"branch":"job-1","cwd":"/tmp/wt"\n');
    const refusal = unwrapErr(recordedSpawnHarness({ home, named: undefined, slug: "job-1" }));
    expect(refusal).toHaveLength(1);
    expect(refusal[0]).toContain("so which harness job-1 was seated on is unknown");
  });

  it("refuses an omitted --harness over a ledger that will not read, rather than guessing either harness", () => {
    const home = freshHome();
    mkdirSync(sessionLogPath({ home }), { recursive: true });
    const refusal = unwrapErr(recordedSpawnHarness({ home, named: undefined, slug: "a-doc" }));
    expect(refusal).toHaveLength(1);
    expect(refusal[0]).toContain("so which harness a-doc was seated on is unknown");
  });
});
