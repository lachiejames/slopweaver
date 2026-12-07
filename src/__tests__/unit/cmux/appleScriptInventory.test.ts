/**
 * cmux's AppleScript inventory: a reply decoded whole or refused, and the one decision every chair reader shares —
 * the strict socket inventory first, the AppleScript one only when cmux refused that socket to this process.
 */
import { describe, expect, it } from "vitest";

import {
  type CmuxAppleScriptCommand,
  type CmuxAppleScriptError,
  CmuxAppleScriptErrors,
  type CmuxAppleScriptInventory,
  cmuxAppleScriptInventoryCommand,
  cmuxWorkspacePresence,
  parseCmuxAppleScriptInventory,
  readCmuxAppleScriptInventory,
  realRecordedSessionLiveness,
  sessionLivenessAcrossStores,
} from "../../../cmux/appleScriptInventory.js";
import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { CmuxErrors } from "../../../cmux/errors.js";
import { err, ok, type Result, unwrap, unwrapErr } from "../../../lib/result.js";
import { type Measured, measured, unmeasurable } from "../../../measurement/status.js";

const CHAIR = "00000000-0000-4000-8000-0000000000C1";
const OTHER = "71B68111-5487-42D6-8C18-4AD3D6EF6B96";

const REFUSED = CmuxErrors.accessDenied({
  refusal: "Access denied - only processes started inside cmux can connect",
  socketPath: "/sock",
});

/** A strict-inventory row for one workspace id. */
function row({ workspaceId }: { workspaceId: string }): CmuxWorkspaceSummary {
  return {
    currentDirectory: "/repo",
    description: undefined,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned: false,
    selected: false,
    title: undefined,
    windowId: "window-1",
    workspaceId,
    workspaceRef: "workspace:1",
  };
}

/** An AppleScript read that must never run: the socket answered, so nothing reached the dictionary. */
function neverRead(): Result<CmuxAppleScriptInventory, CmuxAppleScriptError> {
  throw new Error("the AppleScript inventory was read although the socket was not refused");
}

/** A session-liveness ask that must never run: something other than an omitted workspace already decided. */
function neverAsked(): Measured<boolean> {
  throw new Error("the recorded session's liveness was asked although the workspace was not omitted");
}

describe("realRecordedSessionLiveness", () => {
  it("never measures a Codex thread against Claude Code's registry", () => {
    expect(realRecordedSessionLiveness({ home: "/unused", session: { host: "codex", id: "thread-1" } })).toEqual({
      known: false,
      why: "a codex session is not in Claude Code's live-session registry",
    });
  });
});

/** One store's roster, read whole. */
function roster({ live = [], refused = [] }: { live?: readonly string[]; refused?: readonly string[] }) {
  return measured({ value: { blindSpots: [], liveIds: new Set(live), refused } });
}

describe("sessionLivenessAcrossStores", () => {
  it("reads a chair running on another plan's store as running, though the default store lacks it", () => {
    expect(
      sessionLivenessAcrossStores({ rosters: [roster({}), roster({ live: ["chair"] })], sessionId: "chair" }),
    ).toEqual({ known: true, value: true });
  });

  it("reads it not running only when every store answered and none holds it", () => {
    expect(
      sessionLivenessAcrossStores({ rosters: [roster({}), roster({ live: ["other"] })], sessionId: "chair" }),
    ).toEqual({ known: true, value: false });
  });

  it("withholds the negative when one store could not be read", () => {
    expect(
      sessionLivenessAcrossStores({
        rosters: [roster({}), unmeasurable({ why: "plan-two's registry is unreadable" })],
        sessionId: "chair",
      }),
    ).toEqual({ known: false, why: "the live-session registry could not be read — plan-two's registry is unreadable" });
  });

  it("still reads running when another store could not be read", () => {
    expect(
      sessionLivenessAcrossStores({
        rosters: [unmeasurable({ why: "unreadable" }), roster({ live: ["chair"] })],
        sessionId: "chair",
      }),
    ).toEqual({ known: true, value: true });
  });

  it("withholds the negative when a store holds a file that would not decode", () => {
    expect(
      sessionLivenessAcrossStores({ rosters: [roster({ refused: ["1234.json"] })], sessionId: "chair" }).known,
    ).toBe(false);
  });

  it("measures nothing from no store at all", () => {
    expect(sessionLivenessAcrossStores({ rosters: [], sessionId: "chair" })).toEqual({
      known: false,
      why: "no Claude store was read, so no registry could say it ended",
    });
  });
});

describe("parseCmuxAppleScriptInventory", () => {
  it("decodes every workspace id cmux lists", () => {
    const parsed = parseCmuxAppleScriptInventory({ text: JSON.stringify({ running: true, workspaceIds: [CHAIR] }) });
    expect(unwrap(parsed)).toEqual({ kind: "running", workspaceIds: [CHAIR] });
  });

  it("decodes a running cmux with no workspaces as an empty inventory", () => {
    const parsed = parseCmuxAppleScriptInventory({ text: JSON.stringify({ running: true, workspaceIds: [] }) });
    expect(unwrap(parsed)).toEqual({ kind: "running", workspaceIds: [] });
  });

  it("decodes a stopped cmux as not running", () => {
    expect(unwrap(parseCmuxAppleScriptInventory({ text: '{"running":false}' }))).toEqual({ kind: "not-running" });
  });

  it("refuses a reply that is not JSON", () => {
    const parsed = parseCmuxAppleScriptInventory({ text: "execution error" });
    expect(unwrapErr(parsed).code).toBe("APPLESCRIPT_MALFORMED_REPLY");
  });

  it("refuses a reply with no boolean running field", () => {
    const parsed = parseCmuxAppleScriptInventory({ text: '{"running":"yes","workspaceIds":[]}' });
    expect(unwrapErr(parsed).message).toContain('no boolean field "running"');
  });

  it("refuses a running reply with no id list", () => {
    const parsed = parseCmuxAppleScriptInventory({ text: '{"running":true}' });
    expect(unwrapErr(parsed).message).toContain('no array field "workspaceIds"');
  });

  it("refuses the whole reply over one id that is not a string, rather than dropping it", () => {
    const parsed = parseCmuxAppleScriptInventory({ text: JSON.stringify({ running: true, workspaceIds: [CHAIR, 7] }) });
    expect(unwrapErr(parsed).message).toContain("workspaceIds[1] is not an id");
  });

  it("refuses the whole reply over an empty id", () => {
    const parsed = parseCmuxAppleScriptInventory({ text: JSON.stringify({ running: true, workspaceIds: [" "] }) });
    expect(unwrapErr(parsed).message).toContain("workspaceIds[0] is not an id");
  });
});

describe("readCmuxAppleScriptInventory", () => {
  it("runs the constant JXA program by bundle id, never launching cmux", () => {
    const command = cmuxAppleScriptInventoryCommand();
    expect(command.file).toBe("/usr/bin/osascript");
    expect(command.args.slice(0, 3)).toEqual(["-l", "JavaScript", "-e"]);
    expect(command.args).toHaveLength(4);
    expect(command.args[3]).toContain('Application("com.cmuxterm.app")');
    expect(command.args[3]).toContain("if (!cmux.running())");
  });

  it("decodes what the program printed", () => {
    const seen: CmuxAppleScriptCommand[] = [];
    const read = readCmuxAppleScriptInventory({
      run: ({ command }) => {
        seen.push(command);
        return ok(JSON.stringify({ running: true, workspaceIds: [OTHER] }));
      },
    });
    expect(unwrap(read)).toEqual({ kind: "running", workspaceIds: [OTHER] });
    expect(seen).toEqual([cmuxAppleScriptInventoryCommand()]);
  });

  it("names a failed osascript run", () => {
    const read = readCmuxAppleScriptInventory({
      run: () => err("Not authorized to send Apple events to cmux. (-1743)"),
    });
    expect(unwrapErr(read)).toEqual(
      CmuxAppleScriptErrors.readFailed({ why: "Not authorized to send Apple events to cmux. (-1743)" }),
    );
  });
});

describe("cmuxWorkspacePresence", () => {
  it("reads a workspace the strict socket inventory lists as listed, without asking AppleScript", () => {
    const presence = cmuxWorkspacePresence({
      readAppleScript: neverRead,
      recordedSessionLive: neverAsked,
      strict: ok([row({ workspaceId: CHAIR })]),
      workspaceId: CHAIR,
    });
    expect(presence).toEqual({ kind: "listed" });
  });

  it("reads a workspace a whole strict inventory omits as absent, asking nothing else", () => {
    const presence = cmuxWorkspacePresence({
      readAppleScript: neverRead,
      recordedSessionLive: neverAsked,
      strict: ok([row({ workspaceId: OTHER })]),
      workspaceId: CHAIR,
    });
    expect(presence).toEqual({ kind: "absent" });
  });

  it("confirms nothing on a socket failure other than the access refusal", () => {
    const broken = CmuxErrors.socketUnavailable({ detail: "connect ENOENT", socketPath: "/sock" });
    const presence = cmuxWorkspacePresence({
      readAppleScript: neverRead,
      recordedSessionLive: neverAsked,
      strict: err(broken),
      workspaceId: CHAIR,
    });
    expect(presence).toEqual({ kind: "unreadable", why: broken.message });
  });

  it("asks AppleScript when cmux refused the socket, and reads a listed chair as listed without asking more", () => {
    const presence = cmuxWorkspacePresence({
      readAppleScript: () => ok({ kind: "running", workspaceIds: [OTHER, CHAIR] }),
      recordedSessionLive: neverAsked,
      strict: err(REFUSED),
      workspaceId: CHAIR,
    });
    expect(presence).toEqual({ kind: "listed" });
  });

  it("reads a chair AppleScript omits as absent only when its session is measured not running", () => {
    const presence = cmuxWorkspacePresence({
      readAppleScript: () => ok({ kind: "running", workspaceIds: [OTHER] }),
      recordedSessionLive: () => measured({ value: false }),
      strict: err(REFUSED),
      workspaceId: CHAIR,
    });
    expect(presence).toEqual({ kind: "absent" });
  });

  it("reads a chair AppleScript omits as listed while its session still runs, the window projection's gap", () => {
    const presence = cmuxWorkspacePresence({
      readAppleScript: () => ok({ kind: "running", workspaceIds: [] }),
      recordedSessionLive: () => measured({ value: true }),
      strict: err(REFUSED),
      workspaceId: CHAIR,
    });
    expect(presence).toEqual({ kind: "listed" });
  });

  it("confirms nothing when AppleScript omits the chair and its session cannot be measured", () => {
    const presence = cmuxWorkspacePresence({
      readAppleScript: () => ok({ kind: "running", workspaceIds: [OTHER] }),
      recordedSessionLive: () => unmeasurable<boolean>({ why: "the live-session registry could not be read" }),
      strict: err(REFUSED),
      workspaceId: CHAIR,
    });
    expect(presence).toEqual({
      kind: "unreadable",
      why:
        "cmux refused its socket to a process it did not start, and its AppleScript windows omit the workspace, but " +
        "whether the chair's session still runs could not be measured: the live-session registry could not be read",
    });
  });

  it("confirms nothing when AppleScript says cmux is not running", () => {
    const presence = cmuxWorkspacePresence({
      readAppleScript: () => ok({ kind: "not-running" }),
      recordedSessionLive: neverAsked,
      strict: err(REFUSED),
      workspaceId: CHAIR,
    });
    expect(presence).toEqual({
      kind: "unreadable",
      why: "cmux refused its socket to a process it did not start, and its AppleScript dictionary says cmux is not running",
    });
  });

  it("confirms nothing when the AppleScript read failed, naming both refusals", () => {
    const failed = CmuxAppleScriptErrors.readFailed({ why: "-1743" });
    const presence = cmuxWorkspacePresence({
      readAppleScript: () => err(failed),
      recordedSessionLive: neverAsked,
      strict: err(REFUSED),
      workspaceId: CHAIR,
    });
    expect(presence).toEqual({
      kind: "unreadable",
      why: `cmux refused its socket to a process it did not start, and ${failed.message}`,
    });
  });
});
