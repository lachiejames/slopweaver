/*
 * A chair the desktop app hosts is read through the app: the app vouches for the pinned session and that session's
 * own transcript is judged. Every way the read cannot see is `app-chair-unread`, never `cmux-unanswered`, because only
 * that second cause opens the caller-only pass. The transport is a plain scripted function, a seam and not a mock.
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { err, ok, type Result } from "../../../lib/result.js";
import type { AppHarnessRequest, AppHarnessResponse } from "../../../sessionHarness/appProtocol.js";
import { AppSessionOriginErrors } from "../../../sessionHarness/appSessionOrigin.js";
import type { AppTransport, AppTransportFailure } from "../../../sessionHarness/appSocketTransport.js";
import type { AppSupervisorPinRecord } from "../../../sessions/supervisorPin.js";
import { readAppChairThrough } from "../../../supervisor/chairReadForPin.js";
import { CODEX_PIN_HAS_NO_CLAUDE_CHAIR } from "../../../supervisor/recordedChairTarget.js";

const APP_ID = "a0000107-0000-4000-8000-0000000000a1";
const CLAUDE_ID = "a0000023-0000-4000-8000-000000000026";

/** The frozen, field-trimmed transcript of the chair a safeguard fallback reseated on Opus. */
const FIXTURE = join(import.meta.dirname, "../../fixtures/supervisor/chair-fallback-a0000023.jsonl");

/** A Claude chair pinned on an app session, as `cmux pin` records it inside the app. */
const CLAUDE_PIN: AppSupervisorPinRecord = {
  appSessionId: APP_ID,
  pinnedAtIso: "2026-11-09T01:00:00.000Z",
  session: { host: "claude-code", id: CLAUDE_ID },
};

/** The session the app answers `session.origin` with when it vouches for {@link CLAUDE_PIN}. */
const SNAPSHOT = {
  directory: "/work/acme",
  handle: `app:${APP_ID}`,
  ledgerKey: "abc-1",
  openedAtIso: "2026-11-09T01:00:00.000Z",
  sessionId: APP_ID,
  state: "idle",
  title: "abc-1",
  vendor: "claude",
} as const;

/** Every temp `~/.claude` this file minted, removed after each test. */
const minted: string[] = [];

afterEach(() => {
  for (const dir of minted.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/**
 * A throwaway `~/.claude`, holding the chair's transcript only when asked.
 *
 * @param withTranscript whether the pinned session's transcript is copied in
 * @returns the directory
 */
function claudeHome({ withTranscript }: { withTranscript: boolean }): string {
  const dir = mkdtempSync(join(tmpdir(), "chair-app-"));
  minted.push(dir);
  const project = join(dir, "projects", "-work-acme");
  mkdirSync(project, { recursive: true });
  if (withTranscript) {
    copyFileSync(FIXTURE, join(project, `${CLAUDE_ID}.jsonl`));
  }
  return dir;
}

/** A transport answering one scripted outcome, and the requests it was handed, in order. */
function scripted({ answer }: { answer: Result<AppHarnessResponse, AppTransportFailure> }): {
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

/** A transport answering scripted outcomes in order, one per request, and the requests it was handed. */
function sequenced({ answers }: { answers: readonly Result<AppHarnessResponse, AppTransportFailure>[] }): {
  transport: AppTransport;
  asked: AppHarnessRequest[];
} {
  const asked: AppHarnessRequest[] = [];
  const transport: AppTransport = async ({ request }) => {
    const answer = answers[asked.length];
    asked.push(request);
    if (answer === undefined) {
      throw new Error(`no scripted answer for request ${String(asked.length)}`);
    }
    return answer;
  };
  return { asked, transport };
}

/** The app's refusal of an origin claim on a session it no longer hosts, as `desktop/src/sessionOrigin.ts` words it. */
const ORIGIN_UNREACHABLE = err<AppHarnessResponse, AppTransportFailure>({
  code: "ORIGIN_REFUSED",
  kind: "refused",
  message: `no reachable app session ${APP_ID}`,
});

/** The origin refusal line the read prints, for {@link ORIGIN_UNREACHABLE}. */
const UNVOUCHED = `the desktop app did not vouch for the pinned chair app:${APP_ID} (${AppSessionOriginErrors.refused({ message: `no reachable app session ${APP_ID}` }).message})`;

describe("readAppChairThrough — a gone chair is only the app's positive answer", () => {
  it("reads an origin refusal over an answered list that lacks the session as gone-chair, labelled app:<id>", async () => {
    const { asked, transport } = sequenced({ answers: [ORIGIN_UNREACHABLE, ok({ kind: "sessions", sessions: [] })] });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: true }),
      pin: CLAUDE_PIN,
      transport,
    });

    expect(asked).toStrictEqual([
      { appSessionId: APP_ID, kind: "session.origin", vendor: "claude", vendorSessionId: CLAUDE_ID },
      { kind: "list" },
    ]);
    expect(read).toStrictEqual({
      cause: "gone-chair",
      chairLabel: `app:${APP_ID}`,
      kind: "unresolved",
      why: `the desktop app answered that it hosts no live session app:${APP_ID}`,
    });
  });

  it("reads a session the answered list carries as closed as gone-chair", async () => {
    const { transport } = sequenced({
      answers: [ORIGIN_UNREACHABLE, ok({ kind: "sessions", sessions: [{ ...SNAPSHOT, state: "closed" }] })],
    });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: true }),
      pin: CLAUDE_PIN,
      transport,
    });

    expect(read).toStrictEqual({
      cause: "gone-chair",
      chairLabel: `app:${APP_ID}`,
      kind: "unresolved",
      why: `the desktop app answered that it hosts no live session app:${APP_ID}`,
    });
  });

  it("keeps a refused origin the list still carries as idle as app-chair-unread: a vendor mismatch is not absence", async () => {
    const { transport } = sequenced({ answers: [ORIGIN_UNREACHABLE, ok({ kind: "sessions", sessions: [SNAPSHOT] })] });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: true }),
      pin: CLAUDE_PIN,
      transport,
    });

    expect(read).toStrictEqual({
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `${UNVOUCHED}; the app still lists app:${APP_ID} as idle, so it is not gone`,
    });
  });

  it("keeps a session the list carries as failed as app-chair-unread, never gone", async () => {
    const { transport } = sequenced({
      answers: [ORIGIN_UNREACHABLE, ok({ kind: "sessions", sessions: [{ ...SNAPSHOT, state: "failed" }] })],
    });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: true }),
      pin: CLAUDE_PIN,
      transport,
    });

    expect(read).toStrictEqual({
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `${UNVOUCHED}; the app still lists app:${APP_ID} as failed, so it is not gone`,
    });
  });

  it("keeps a refused origin whose list finds the app unreachable as app-chair-unread, never gone", async () => {
    const { transport } = sequenced({
      answers: [ORIGIN_UNREACHABLE, err({ causeCode: "ENOENT", kind: "unreachable", message: "not serving" })],
    });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: true }),
      pin: CLAUDE_PIN,
      transport,
    });

    expect(read).toStrictEqual({
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `${UNVOUCHED}; whether app:${APP_ID} is gone could not be read (not serving)`,
    });
  });

  it("keeps a refused origin whose list times out as app-chair-unread, never gone", async () => {
    const { transport } = sequenced({
      answers: [ORIGIN_UNREACHABLE, err({ causeCode: "TIMEOUT", kind: "unreachable", message: "timed out" })],
    });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: true }),
      pin: CLAUDE_PIN,
      transport,
    });

    expect(read).toStrictEqual({
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `${UNVOUCHED}; whether app:${APP_ID} is gone could not be read (timed out)`,
    });
  });

  it("asks for no list when the origin call itself found the app silent", async () => {
    const { asked, transport } = sequenced({
      answers: [err({ causeCode: "TIMEOUT", kind: "unreachable", message: "timed out" })],
    });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: true }),
      pin: CLAUDE_PIN,
      transport,
    });

    expect(asked).toHaveLength(1);
    expect(read).toStrictEqual({
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `the desktop app did not vouch for the pinned chair app:${APP_ID} (${AppSessionOriginErrors.unavailable({ message: "timed out" }).message})`,
    });
  });
});

describe("readAppChairThrough", () => {
  it("resolves a Claude app chair the app vouches for, judging that one session's transcript", async () => {
    const { asked, transport } = scripted({ answer: ok({ kind: "session-origin", session: SNAPSHOT }) });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: true }),
      pin: CLAUDE_PIN,
      transport,
    });

    expect(asked).toStrictEqual([
      { appSessionId: APP_ID, kind: "session.origin", vendor: "claude", vendorSessionId: CLAUDE_ID },
    ]);
    expect(read).toMatchObject({
      directory: "/work/acme",
      kind: "resolved",
      location: { appSessionId: APP_ID, kind: "app" },
      sessions: [{ sessionId: CLAUDE_ID, verdict: { kind: "off-fable", model: "claude-opus-4-8" } }],
    });
  });

  it("reads a Codex app chair as codex-chair and never asks the app", async () => {
    const { asked, transport } = scripted({ answer: ok({ kind: "session-origin", session: SNAPSHOT }) });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: false }),
      pin: { ...CLAUDE_PIN, session: { host: "codex", id: "thread-1" } },
      transport,
    });

    expect(asked).toStrictEqual([]);
    expect(read).toStrictEqual({
      cause: "codex-chair",
      kind: "unresolved",
      why: `app:${APP_ID}: ${CODEX_PIN_HAS_NO_CLAUDE_CHAIR}`,
    });
  });

  it("reads an origin the app refuses, and a list it answers unreadably, as app-chair-unread naming both lines", async () => {
    const { transport } = scripted({ answer: err({ code: "ORIGIN_REFUSED", kind: "refused", message: "no match" }) });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: true }),
      pin: CLAUDE_PIN,
      transport,
    });

    expect(read).toStrictEqual({
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `the desktop app did not vouch for the pinned chair app:${APP_ID} (${AppSessionOriginErrors.refused({ message: "no match" }).message}); whether app:${APP_ID} is gone could not be read (no match)`,
    });
  });

  it("reads an app that is not serving as app-chair-unread, never as cmux-unanswered", async () => {
    const { transport } = scripted({
      answer: err({ causeCode: "ENOENT", kind: "unreachable", message: "not serving" }),
    });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: true }),
      pin: CLAUDE_PIN,
      transport,
    });

    expect(read).toStrictEqual({
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `the desktop app did not vouch for the pinned chair app:${APP_ID} (${AppSessionOriginErrors.unavailable({ message: "not serving" }).message})`,
    });
  });

  it("reads a vouched chair with no transcript as app-chair-unread, never as Fable", async () => {
    const { transport } = scripted({ answer: ok({ kind: "session-origin", session: SNAPSHOT }) });

    const read = await readAppChairThrough({
      claudeHome: claudeHome({ withTranscript: false }),
      pin: CLAUDE_PIN,
      transport,
    });

    expect(read).toStrictEqual({
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `the pinned chair app:${APP_ID} is live, but no transcript was found for this session`,
    });
  });
});
