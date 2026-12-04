/**
 * `discoverAppContinuation`: a slug's torn ledger row STOPS a spawn on either harness, before the app is ever asked,
 * rather than reading as "no session" and opening a second one beside it. And a recorded session the app can never
 * resume — listed `closed` or `failed`, or answered `SESSION_NOT_FOUND` by its journal — continues nothing, so the
 * run is reseated on a fresh card rather than refused on every retry with "session … is closed in this run of the
 * app, so it is not resumed".
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { err, ok, type Result } from "#lib/result.js";
import { discoverAppContinuation } from "../../../../../cli/commands/cmux/spawnAppContinuation.js";
import { EXIT_ERROR } from "../../../../../cli/exitCodes.js";
import type {
  AppHarnessRequest,
  AppHarnessResponse,
  AppLaunchSpec,
  AppSessionSnapshot,
} from "../../../../../sessionHarness/appProtocol.js";
import type { AppTransport, AppTransportFailure } from "../../../../../sessionHarness/appSocketTransport.js";
import { appendSessionEvent, sessionLogPath } from "../../../../../sessions/sessionStore.js";

/** A `spawned` app row for `a-doc`, torn before its closing brace as a crashed append leaves it. */
const TORN_A_DOC =
  '{"schemaVersion":1,"kind":"spawned","slug":"a-doc","sessionKey":"a-doc","harness":"app","sessionId":"id-1"';

/** The Claude launch a recovery journal recorded for session `0b5e`. */
const CLAUDE_SPEC: AppLaunchSpec = {
  claudeMdExcludes: [],
  credential: { kind: "store", secureStorageDir: "/home/claude-plan-2" },
  directory: "/work/tree-7",
  ledgerKey: "a-doc",
  model: "opus",
  pluginDir: "/work/repo",
  title: "a-doc",
  vendor: "claude",
};

/** The Codex launch a recovery journal recorded for session `0b5e`. */
const CODEX_SPEC: AppLaunchSpec = {
  codexHome: "/home/acme/.codex-two",
  directory: "/work/tree-7",
  judgedInstanceId: "instance-a",
  ledgerKey: "a-doc",
  title: "a-doc",
  vendor: "codex",
};

/** Session `0b5e` as the app's list shows it, in the state a case names. */
function snapshot({ state }: { state: AppSessionSnapshot["state"] }): AppSessionSnapshot {
  return {
    directory: "/work/tree-7",
    handle: "app:0b5e",
    ledgerKey: "a-doc",
    openedAtIso: "2026-12-04T15:00:00.000Z",
    sessionId: "0b5e",
    state,
    title: "a-doc",
    vendor: "claude",
  };
}

/** A transport answering each request with the next scripted answer, recording what it was asked. */
function scriptedTransport({ answers }: { answers: readonly Result<AppHarnessResponse, AppTransportFailure>[] }): {
  transport: AppTransport;
  asked: AppHarnessRequest[];
} {
  const asked: AppHarnessRequest[] = [];
  const transport: AppTransport = async ({ request }) => {
    const answer = answers[asked.length];
    asked.push(request);
    if (answer === undefined) {
      return err({ code: "BAD_REQUEST", kind: "refused", message: `no scripted answer for ${request.kind}` });
    }
    return answer;
  };
  return { asked, transport };
}

/** A transport recording every request and answering none, so a test can prove the app was never asked. */
function recordingTransport(): { transport: AppTransport; asked: AppHarnessRequest[] } {
  const asked: AppHarnessRequest[] = [];
  const transport: AppTransport = async ({ request }) => {
    asked.push(request);
    return err({ causeCode: "ECONNREFUSED", kind: "unreachable", message: "no app in a unit test" });
  };
  return { asked, transport };
}

describe("discoverAppContinuation", () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });
  const freshHome = (): string => {
    const home = mkdtempSync(join(tmpdir(), "spawn-continuation-"));
    homes.push(home);
    return home;
  };
  const homeWithTornRow = (): string => {
    const home = freshHome();
    const path = sessionLogPath({ home });
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${TORN_A_DOC}\n`);
    return home;
  };

  it("continues nothing for a home that never tracked a session, without asking the app", async () => {
    const { asked, transport } = recordingTransport();
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: freshHome(),
      slug: "a-doc",
      transport,
    });
    expect(found).toEqual({ kind: "none" });
    expect(asked).toEqual([]);
  });

  it("refuses an app spawn over the slug's torn row rather than opening a second session", async () => {
    const { asked, transport } = recordingTransport();
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: homeWithTornRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toBe(EXIT_ERROR);
    expect(asked).toEqual([]);
  });

  it("refuses a cmux spawn over the slug's torn row too, since its newest app session may still run", async () => {
    const { asked, transport } = recordingTransport();
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "cmux",
      home: homeWithTornRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toBe(EXIT_ERROR);
    expect(asked).toEqual([]);
  });

  /** A home whose ledger holds one OPEN app row for `a-doc`, recording app session `0b5e`. */
  const homeWithOpenAppRow = (): string => {
    const home = freshHome();
    appendSessionEvent({
      event: {
        branch: "a-doc",
        cwd: "/work/tree-7",
        harness: "app",
        kind: "spawned",
        sessionId: "0b5e",
        sessionKey: "a-doc",
        slug: "a-doc",
        surfaceRef: "app:0b5e",
        tsIso: "2026-12-04T15:00:00.000Z",
        workspaceRef: "app:0b5e",
      },
      home,
    });
    return home;
  };

  it.each(["closed", "failed"] as const)(
    "continues nothing past a recorded session the app lists %s, asking only the list, so a fresh card opens",
    async (state) => {
      const { asked, transport } = scriptedTransport({
        answers: [ok({ kind: "sessions", sessions: [snapshot({ state })] })],
      });
      const found = await discoverAppContinuation({
        driver: "claude",
        harness: "app",
        home: homeWithOpenAppRow(),
        slug: "a-doc",
        transport,
      });
      expect(found).toEqual({ kind: "none" });
      expect(asked).toEqual([{ kind: "list" }]);
    },
  );

  it.each(["starting", "idle", "running", "stopping"] as const)(
    "refuses a recorded session the app lists %s, never inspecting it",
    async (state) => {
      const { asked, transport } = scriptedTransport({
        answers: [ok({ kind: "sessions", sessions: [snapshot({ state })] })],
      });
      const found = await discoverAppContinuation({
        driver: "claude",
        harness: "app",
        home: homeWithOpenAppRow(),
        slug: "a-doc",
        transport,
      });
      expect(found).toBe(EXIT_ERROR);
      expect(asked).toEqual([{ kind: "list" }]);
    },
  );

  it("stays refused on a session listed stopping even when it would read closed a moment later, never re-reading the list into a second card", async () => {
    const { asked, transport } = scriptedTransport({
      answers: [
        ok({ kind: "sessions", sessions: [snapshot({ state: "stopping" })] }),
        ok({ kind: "sessions", sessions: [snapshot({ state: "closed" })] }),
      ],
    });
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: homeWithOpenAppRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toBe(EXIT_ERROR);
    expect(asked).toEqual([{ kind: "list" }]);
  });

  it("reads the app's list on the 60s request bound, never session watch's shorter one that would refuse a slow app", async () => {
    const bounds: { kind: string; timeoutMs: number }[] = [];
    const transport: AppTransport = async ({ request, timeoutMs }) => {
      bounds.push({ kind: request.kind, timeoutMs });
      return ok({ kind: "sessions", sessions: [snapshot({ state: "closed" })] });
    };
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "cmux",
      home: homeWithOpenAppRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toEqual({ kind: "none" });
    expect(bounds).toEqual([{ kind: "list", timeoutMs: 60_000 }]);
  });

  it("refuses when the app's list cannot be read, never inspecting", async () => {
    const { asked, transport } = recordingTransport();
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: homeWithOpenAppRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toBe(EXIT_ERROR);
    expect(asked).toEqual([{ kind: "list" }]);
  });

  it("resumes a Claude session the app no longer lists once its journal still records the launch", async () => {
    const { asked, transport } = scriptedTransport({
      answers: [
        ok({ kind: "sessions", sessions: [] }),
        ok({ kind: "launch-spec", sessionId: "0b5e", spec: CLAUDE_SPEC }),
      ],
    });
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: homeWithOpenAppRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toEqual({ kind: "claude", sessionId: "0b5e" });
    expect(asked).toEqual([{ kind: "list" }, { kind: "launch.inspect", sessionId: "0b5e" }]);
  });

  it("resumes a Codex session the app no longer lists on the CODEX_HOME its journal recorded", async () => {
    const { transport } = scriptedTransport({
      answers: [
        ok({ kind: "sessions", sessions: [] }),
        ok({ kind: "launch-spec", sessionId: "0b5e", spec: CODEX_SPEC }),
      ],
    });
    const found = await discoverAppContinuation({
      driver: "codex",
      harness: "app",
      home: homeWithOpenAppRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toEqual({ codexHome: "/home/acme/.codex-two", kind: "codex", sessionId: "0b5e" });
  });

  it("continues nothing when the journal answers SESSION_NOT_FOUND for a session the app no longer lists", async () => {
    const { asked, transport } = scriptedTransport({
      answers: [
        ok({ kind: "sessions", sessions: [] }),
        err({
          code: "SESSION_NOT_FOUND",
          kind: "refused",
          message: "session 0b5e was stopped from its card or a close, so its launch is not offered for a resume",
        }),
      ],
    });
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: homeWithOpenAppRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toEqual({ kind: "none" });
    expect(asked).toEqual([{ kind: "list" }, { kind: "launch.inspect", sessionId: "0b5e" }]);
  });

  it("refuses when the journal fails for any other reason, never opening fresh", async () => {
    const { transport } = scriptedTransport({
      answers: [
        ok({ kind: "sessions", sessions: [] }),
        err({
          code: "OPERATION_FAILED",
          kind: "refused",
          message: "the recovery journal has lines no row decodes from (3)",
        }),
      ],
    });
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: homeWithOpenAppRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toBe(EXIT_ERROR);
  });

  it("refuses an inspection answer of the wrong kind", async () => {
    const { transport } = scriptedTransport({
      answers: [ok({ kind: "sessions", sessions: [] }), ok({ kind: "aborted" })],
    });
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: homeWithOpenAppRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toBe(EXIT_ERROR);
  });

  it("refuses a recorded launch whose vendor is not the driver's", async () => {
    const { transport } = scriptedTransport({
      answers: [
        ok({ kind: "sessions", sessions: [] }),
        ok({ kind: "launch-spec", sessionId: "0b5e", spec: CODEX_SPEC }),
      ],
    });
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: homeWithOpenAppRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toBe(EXIT_ERROR);
  });

  it("lets a cmux spawn past an app session the list no longer shows without asking its journal", async () => {
    const { asked, transport } = scriptedTransport({ answers: [ok({ kind: "sessions", sessions: [] })] });
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "cmux",
      home: homeWithOpenAppRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toEqual({ kind: "none" });
    expect(asked).toEqual([{ kind: "list" }]);
  });

  it("refuses a cmux spawn beside an app session the list still shows running", async () => {
    const { transport } = scriptedTransport({
      answers: [ok({ kind: "sessions", sessions: [snapshot({ state: "running" })] })],
    });
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "cmux",
      home: homeWithOpenAppRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toBe(EXIT_ERROR);
  });

  it("opens fresh for another slug beside a torn row that is not its own", async () => {
    const { asked, transport } = recordingTransport();
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: homeWithTornRow(),
      slug: "b-doc",
      transport,
    });
    expect(found).toEqual({ kind: "none" });
    expect(asked).toEqual([]);
  });
});
