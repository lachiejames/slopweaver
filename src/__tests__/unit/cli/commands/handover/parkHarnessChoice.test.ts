/**
 * Which harness `handover park` closes a run's seat through: the run's recorded ledger row, the caller's own app
 * session only when the run has none, and a refusal — never a guess — when the ledger or the caller's claim will not
 * read.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { parkHarnessChoice, readParkHarness } from "../../../../../cli/commands/handover/parkHarnessChoice.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { foldSessions, parseSessionLog, type SessionItem } from "../../../../../sessions/session.js";
import { appendSessionEvent, readSessionLogText, sessionLogPath } from "../../../../../sessions/sessionStore.js";
import { home, removeFixtureDirs } from "../session/closeDoneHarness.js";

afterEach(removeFixtureDirs);

const APP_ID = "0b5e0b5e-0000-4000-8000-000000000001";
const VENDOR_ID = "c1a0de00-0000-4000-8000-000000000002";
const APP_CALLER = { CLAUDE_CODE_SESSION_ID: VENDOR_ID, SLOPWEAVER_APP_SESSION_ID: APP_ID };

/** Record a spawned row for `slug` on `harness` (a cmux row written before the field carries none). */
function row({ stateHome, slug, harness }: { stateHome: string; slug: string; harness?: "app" | "cmux" }): void {
  appendSessionEvent({
    event: {
      branch: slug,
      cwd: `/wt/${slug}`,
      ...(harness === undefined ? {} : { harness }),
      kind: "spawned",
      ...(harness === "app" ? { sessionId: APP_ID } : {}),
      sessionKey: slug,
      slug,
      surfaceRef: "surface:1",
      tsIso: "2026-12-04T15:00:00.000Z",
      workspaceRef: harness === "app" ? `app:${APP_ID}` : "workspace:1",
    },
    home: stateHome,
  });
}

/** The folded ledger under `stateHome`. */
function items({ stateHome }: { stateHome: string }): readonly SessionItem[] {
  return foldSessions({ events: parseSessionLog({ text: readSessionLogText({ home: stateHome }) }).events });
}

describe("parkHarnessChoice", () => {
  it("takes the run's recorded harness over the caller's, in both directions, and the caller's only with no row", () => {
    const fixture = home();
    row({ harness: "app", slug: "on-app", stateHome: fixture.home });
    row({ harness: "cmux", slug: "on-cmux", stateHome: fixture.home });
    row({ slug: "before-the-field", stateHome: fixture.home });
    const folded = items({ stateHome: fixture.home });
    const choices = [
      ["on-app", undefined],
      ["on-cmux", APP_ID],
      ["before-the-field", APP_ID],
      ["no-row", APP_ID],
      ["no-row", undefined],
    ].map(([slug, callerAppSessionId]) => parkHarnessChoice({ callerAppSessionId, items: folded, slug: slug! }));
    expect(choices).toEqual(["app", "cmux", "cmux", "app", "cmux"]);
  });
});

describe("readParkHarness", () => {
  it("carries the caller's word on its own session to the harness chosen: its app claim on the app, its workspace on cmux", () => {
    const fixture = home();
    row({ harness: "cmux", slug: "on-cmux", stateHome: fixture.home });
    const app = unwrap(readParkHarness({ env: APP_CALLER, home: fixture.home, slug: "no-row" }));
    const cmux = unwrap(readParkHarness({ env: { CMUX_WORKSPACE_ID: "ws-7" }, home: fixture.home, slug: "on-cmux" }));
    expect([app, cmux]).toEqual([
      { callerClaim: { appSessionId: APP_ID, session: { host: "claude-code", id: VENDOR_ID } }, harness: "app" },
      { callerSessionId: "ws-7", harness: "cmux" },
    ]);
  });

  it("refuses a ledger line that will not read and may be the run's, rather than read it as no row", () => {
    const fixture = home();
    const path = sessionLogPath({ home: fixture.home });
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, '{"kind":"spawned","slug":"torn-run","sessionKey":"torn\n');
    const refused = unwrapErr(readParkHarness({ env: APP_CALLER, home: fixture.home, slug: "torn-run" }));
    expect(refused.join("\n")).toContain("which harness torn-run's seat is on is unknown");
  });

  it("refuses an app session claim that will not stand, rather than fall back to cmux", () => {
    const fixture = home();
    const refused = unwrapErr(
      readParkHarness({ env: { SLOPWEAVER_APP_SESSION_ID: APP_ID }, home: fixture.home, slug: "no-row" }),
    );
    expect(refused.join("\n")).toContain("but no Claude Code or Codex session id is set to prove it by");
  });

  it("goes through cmux for a run the ledger records on cmux, even when the caller's app claim would not stand", () => {
    const fixture = home();
    row({ harness: "cmux", slug: "on-cmux", stateHome: fixture.home });
    const ambiguous = { ...APP_CALLER, CMUX_WORKSPACE_ID: "ws-7" };
    const claimRefused = unwrapErr(readParkHarness({ env: ambiguous, home: fixture.home, slug: "no-row" }));
    const recorded = unwrap(readParkHarness({ env: ambiguous, home: fixture.home, slug: "on-cmux" }));
    expect([claimRefused.join("\n").includes("so this process is not one session"), recorded]).toEqual([
      true,
      { callerSessionId: "ws-7", harness: "cmux" },
    ]);
  });
});
