/**
 * The recorded chair is the supervisor pin record's session and nothing else: no record is nobody, an unreadable one is
 * unresolved, and the chain journal — history — never stands in for an absent pin or casts doubt on a present one.
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { SupervisorPinRecord } from "../../../sessions/supervisorPin.js";
import { supervisorPinPath, writeSupervisorPin } from "../../../sessions/supervisorPinStore.js";
import { stateHomePaths } from "../../../stateHome.js";
import type { SupervisorLink } from "../../../supervisor/chain.js";
import { appendSupervisorLink } from "../../../supervisor/chainStore.js";
import { readRecordedChair, readRecordedChairHost, recordedChairOf } from "../../../supervisor/recordedChairHost.js";
import type { VisibleSupervisorSession } from "../../../supervisor/session.js";

const CLAUDE: VisibleSupervisorSession = { host: "claude-code", id: "a0000013-0000-4000-8000-000000000014" };
const CODEX: VisibleSupervisorSession = { host: "codex", id: "019a1a98-9b15-7482-8000-000000000001" };

const link = ({ session, at }: { session: VisibleSupervisorSession; at: string }): SupervisorLink => ({
  pinnedAtIso: at,
  session,
  source: "pin",
  workspaceId: "W",
  workspaceRef: "workspace:1",
});

const pin = ({ session }: { session: VisibleSupervisorSession }): SupervisorPinRecord => ({
  pinnedAtIso: "2026-11-05T00:00:00.000Z",
  session,
  workspaceId: "W",
  workspaceRef: "workspace:1",
});

/** A pin carrying BOTH the canonical Codex session and a legacy Claude id — the shape no writer produces. */
const MIXED_PIN = {
  claudeSessionId: CLAUDE.id,
  pinnedAtIso: "2026-11-05T04:00:00.000Z",
  session: CODEX,
  workspaceId: "W",
  workspaceRef: "workspace:1",
};

const scratch: string[] = [];

const freshHome = (): string => {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-chair-host-"));
  scratch.push(home);
  return home;
};

afterEach(() => {
  scratch.splice(0).forEach((dir) => {
    rmSync(dir, { force: true, recursive: true });
  });
});

describe("recordedChairOf", () => {
  it("takes a cmux pin's session, with the workspace that locates it", () => {
    expect(recordedChairOf({ pin: { kind: "pin", record: pin({ session: CLAUDE }) } })).toEqual({
      kind: "session",
      pinnedAtIso: "2026-11-05T00:00:00.000Z",
      session: CLAUDE,
      workspace: { workspaceId: "W", workspaceRef: "workspace:1" },
    });
  });

  it("takes an app pin's session with no cmux workspace", () => {
    const record: SupervisorPinRecord = {
      appSessionId: "app-1",
      pinnedAtIso: "2026-11-05T00:00:00.000Z",
      session: CLAUDE,
    };

    expect(recordedChairOf({ pin: { kind: "pin", record } })).toEqual({
      kind: "session",
      pinnedAtIso: "2026-11-05T00:00:00.000Z",
      session: CLAUDE,
    });
  });

  it("is absent — nobody — with no pin record", () => {
    expect(recordedChairOf({ pin: { kind: "absent" } })).toEqual({ kind: "absent" });
  });

  it("is unresolved, never absent, when the pin is there and does not parse", () => {
    expect(recordedChairOf({ pin: { kind: "unreadable", named: [CODEX], why: "pin shape" } })).toEqual({
      kind: "unresolved",
      why: "pin shape",
    });
  });

  it("is unresolved when the pin's own instant will not parse, never a session with an unusable floor (Codex 4c plan)", () => {
    const record = { ...pin({ session: CODEX }), pinnedAtIso: "not-a-date" };

    expect(recordedChairOf({ pin: { kind: "pin", record } })).toEqual({
      kind: "unresolved",
      why: "the supervisor pin carries an instant that does not parse",
    });
  });
});

describe("readRecordedChair and readRecordedChairHost", () => {
  it("names nobody off a home holding only a chain journal: the chain is history, never a fallback holder", () => {
    const home = freshHome();
    appendSupervisorLink({ home, link: link({ at: "2026-11-05T03:00:00.000Z", session: CODEX }) });

    expect(readRecordedChairHost({ home })).toBe(undefined);
    expect(readRecordedChair({ home })).toEqual({ kind: "absent" });
  });

  it("names no host for an empty home", () => {
    expect(readRecordedChairHost({ home: freshHome() })).toBe(undefined);
  });

  it("reads a valid pin's host even beside a chain line that will not decode", () => {
    const home = freshHome();
    writeSupervisorPin({ home, record: pin({ session: CLAUDE }) });
    appendFileSync(stateHomePaths({ home }).supervisorChainJsonl, "{not json\n", "utf8");

    expect(readRecordedChairHost({ home })).toBe("claude-code");
  });

  it("is unresolved for a mixed Codex pin beside an older Claude chain link, never claude-code", () => {
    const home = freshHome();
    appendSupervisorLink({ home, link: link({ at: "2026-11-05T01:00:00.000Z", session: CLAUDE }) });
    const path = supervisorPinPath({ home });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(MIXED_PIN), "utf8");

    expect(readRecordedChairHost({ home })).toBe("unresolved");
  });

  it("takes the pin's session over a NEWER chain link naming another session: the chain never outranks the record", () => {
    const home = freshHome();
    writeSupervisorPin({ home, record: pin({ session: CLAUDE }) });
    appendSupervisorLink({ home, link: link({ at: "2026-11-05T09:00:00.000Z", session: CODEX }) });

    expect(readRecordedChairHost({ home })).toBe("claude-code");
    expect(readRecordedChair({ home })).toEqual({
      kind: "session",
      pinnedAtIso: "2026-11-05T00:00:00.000Z",
      session: CLAUDE,
      workspace: { workspaceId: "W", workspaceRef: "workspace:1" },
    });
  });

  it("is unresolved for a pin that will not parse, whatever valid link the chain holds", () => {
    const home = freshHome();
    appendSupervisorLink({ home, link: link({ at: "2026-11-05T01:00:00.000Z", session: CLAUDE }) });
    const path = supervisorPinPath({ home });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "{not json", "utf8");

    expect(readRecordedChairHost({ home })).toBe("unresolved");
  });
});
