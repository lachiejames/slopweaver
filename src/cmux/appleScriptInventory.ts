/**
 * cmux's workspace inventory read through its AppleScript dictionary — the door a process cmux did not start can use.
 *
 * ## Why this exists beside the socket
 *
 * cmux refuses a socket client it cannot trace to one of its own surfaces (`SOCKET_UNAVAILABLE`, `access-denied`,
 * `./errors.ts`), and the desktop app is started by Finder, so every verb it runs — `fleet chair` every half minute,
 * and the app-hosted successor's `cmux takeover` — is refused the strict inventory a cmux chair is judged by. A cmux
 * chair then read `unknown` forever and the app's automatic recovery never reseated it. cmux's AppleScript
 * dictionary (`/Applications/cmux.app/Contents/Resources/cmux.sdef`) is the one door it opens to an outside app,
 * gated by macOS Automation consent, which the desktop app already holds for opening tabs
 * (`desktop/src/fleetProcess.ts`). MEASURED: its `window` → `tab` ids are the socket's workspace UUIDs — the pin
 * record's `workspaceId` appeared verbatim among them:
 *
 * ```bash
 * osascript -e 'tell application "cmux" to get id of every tab of every window'
 * ```
 *
 * ## Read whole, and never alone the proof a chair is gone
 *
 * It walks the shape `./strictInventory.ts` does — every window, then every workspace in it — and fails WHOLE where
 * that one fails: any read that throws exits `osascript` non-zero, and the parse refuses a reply carrying a
 * non-string or empty id rather than dropping it. cmux is addressed by bundle id, never by name, and asked
 * `running()` first, so a read never launches it: a stopped cmux confirms nothing, exactly as a socket that will not
 * connect confirms nothing.
 *
 * It is still a WINDOW projection, not cmux's workspace registry: cmux builds it from `scriptableMainWindows()`, which
 * omits a route whose window is momentarily nil (closing, restoring), and the walk is not atomic. So it is enough to
 * say a workspace is listed, and never enough alone to say one is gone: an omitted workspace reads absent only when
 * the recorded chair's own Claude session is also MEASURED not running (`../measurement/sessions.ts`, the registry
 * plus a process check, which withholds a negative while any registry file would not decode). A chair whose process
 * still runs reads listed whatever the projection showed, and one that cannot be measured confirms nothing.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import { readAccountsFile } from "../claude/spawnAccounts.js";
import { defaultSessionsDir, discoverSessions, type SessionRoster, sessionLiveness } from "../measurement/sessions.js";
import { type Measured, measured, unmeasurable } from "../measurement/status.js";
import { stateHomePaths } from "../stateHome.js";
import { claudeHomeDir } from "../supervisor/chairRead.js";
import type { CmuxWorkspaceSummary } from "./client.js";
import type { CmuxError } from "./errors.js";

/** How long one AppleScript read may take: a responsive cmux answers in well under a second. */
const APPLESCRIPT_TIMEOUT_MS = 10_000;

/**
 * The read: every workspace id of every window, or `running: false` without touching cmux. The program is a constant
 * and takes no argv, so nothing a caller holds can change what runs.
 */
const INVENTORY_PROGRAM = `
function run(argv) {
  var cmux = Application("com.cmuxterm.app");
  if (!cmux.running()) { return JSON.stringify({ running: false }); }
  var ids = [];
  var windows = cmux.windows();
  for (var w = 0; w < windows.length; w++) {
    var tabs = windows[w].tabs();
    for (var t = 0; t < tabs.length; t++) { ids.push(tabs[t].id()); }
  }
  return JSON.stringify({ running: true, workspaceIds: ids });
}
`;

/** What cmux's AppleScript dictionary says of its workspaces. */
export type CmuxAppleScriptInventory =
  { readonly kind: "not-running" } | { readonly kind: "running"; readonly workspaceIds: readonly string[] };

/** `osascript` failed: Automation consent refused, cmux hung past the bound, or a read inside the program threw. */
interface AppleScriptReadFailedError {
  readonly code: "APPLESCRIPT_READ_FAILED";
  readonly message: string;
}

/** `osascript` printed something that is not the program's reply. */
interface AppleScriptMalformedReplyError {
  readonly code: "APPLESCRIPT_MALFORMED_REPLY";
  readonly message: string;
}

/** Why the AppleScript inventory could not be read whole. */
export type CmuxAppleScriptError = AppleScriptMalformedReplyError | AppleScriptReadFailedError;

/** Factories for {@link CmuxAppleScriptError}. */
export const CmuxAppleScriptErrors = {
  malformedReply: ({ detail }: { detail: string }): AppleScriptMalformedReplyError => ({
    code: "APPLESCRIPT_MALFORMED_REPLY",
    message: `cmux's AppleScript inventory answered something unreadable: ${detail}`,
  }),
  readFailed: ({ why }: { why: string }): AppleScriptReadFailedError => ({
    code: "APPLESCRIPT_READ_FAILED",
    message: `cmux's AppleScript inventory could not be read: ${why}`,
  }),
} as const;

/** One `osascript` run, as data. */
export interface CmuxAppleScriptCommand {
  readonly file: "/usr/bin/osascript";
  readonly args: readonly string[];
  readonly timeoutMs: number;
}

/** Run one command: what it printed, or why it failed. */
export type CmuxAppleScriptRun = (options: { command: CmuxAppleScriptCommand }) => Result<string, string>;

/**
 * The inventory read, as data.
 *
 * @returns the command
 */
export function cmuxAppleScriptInventoryCommand(): CmuxAppleScriptCommand {
  return {
    args: ["-l", "JavaScript", "-e", INVENTORY_PROGRAM],
    file: "/usr/bin/osascript",
    timeoutMs: APPLESCRIPT_TIMEOUT_MS,
  };
}

/**
 * Decode the program's reply, refusing it whole when any part is not what the program prints.
 *
 * @param text what `osascript` printed, trimmed
 * @returns the inventory, or why the reply cannot be trusted
 */
export function parseCmuxAppleScriptInventory({
  text,
}: {
  text: string;
}): Result<CmuxAppleScriptInventory, CmuxAppleScriptError> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return err(CmuxAppleScriptErrors.malformedReply({ detail: "not JSON" }));
  }
  if (!isRecord(value) || typeof value["running"] !== "boolean") {
    return err(CmuxAppleScriptErrors.malformedReply({ detail: 'no boolean field "running"' }));
  }
  if (!value["running"]) {
    return ok({ kind: "not-running" });
  }
  const entries = value["workspaceIds"];
  if (!Array.isArray(entries)) {
    return err(CmuxAppleScriptErrors.malformedReply({ detail: 'no array field "workspaceIds"' }));
  }
  const workspaceIds: string[] = [];
  for (const [index, entry] of entries.entries()) {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      return err(CmuxAppleScriptErrors.malformedReply({ detail: `workspaceIds[${String(index)}] is not an id` }));
    }
    workspaceIds.push(entry);
  }
  return ok({ kind: "running", workspaceIds });
}

/** Run one command with no shell, stdin closed, and its bound: what it printed, or why it failed. */
function runCmuxAppleScript({ command }: { command: CmuxAppleScriptCommand }): Result<string, string> {
  try {
    const text = execFileSync(command.file, command.args, {
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: command.timeoutMs,
    });
    return ok(text.trim());
  } catch (error: unknown) {
    return err(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Read cmux's workspace inventory through its AppleScript dictionary.
 *
 * @param run runs the read program
 * @returns the inventory, or why it could not be read whole
 */
export function readCmuxAppleScriptInventory({
  run,
}: {
  run: CmuxAppleScriptRun;
}): Result<CmuxAppleScriptInventory, CmuxAppleScriptError> {
  const printed = run({ command: cmuxAppleScriptInventoryCommand() });
  if (printed.isErr()) {
    return err(CmuxAppleScriptErrors.readFailed({ why: printed.error }));
  }
  return parseCmuxAppleScriptInventory({ text: printed.value });
}

/** What cmux's inventory says of one workspace: listed, absent on a whole read, or why it cannot say. */
export type CmuxWorkspacePresence =
  { readonly kind: "listed" } | { readonly kind: "absent" } | { readonly kind: "unreadable"; readonly why: string };

/**
 * Whether a strict read failed because cmux refused its socket to this process — the one failure the AppleScript door
 * stands in for. Every other failure, and every answer, is the socket's to decide.
 *
 * @param strict what `listWorkspacesStrict` answered
 * @returns true only for cmux's access refusal
 */
export function cmuxRefusedThisProcess({
  strict,
}: {
  strict: Result<readonly CmuxWorkspaceSummary[], CmuxError>;
}): boolean {
  return strict.isErr() && strict.error.code === "SOCKET_UNAVAILABLE" && strict.error.reason === "access-denied";
}

/** Why the socket was set aside, said before whatever the AppleScript read found. */
const REFUSED_PREFIX = "cmux refused its socket to a process it did not start, and";

/**
 * Whether cmux lists one workspace: by its strict socket inventory, and — only when cmux refused that socket to this
 * process — by its AppleScript inventory instead. The socket's whole read decides alone, as it always has. The
 * AppleScript projection decides listed alone, and absent only beside the recorded chair's session measured not
 * running (this module's header says why). Any other socket failure, a stopped cmux, a failed AppleScript read or an
 * unmeasurable session confirms nothing.
 *
 * @param strict what `listWorkspacesStrict` answered
 * @param workspaceId the workspace UUID the pin record names
 * @param readAppleScript reads the AppleScript inventory; called only on the socket's access refusal
 * @param recordedSessionLive whether the chair's recorded session still runs; asked only when the projection omits it
 * @returns listed, absent, or why it cannot be told
 */
export function cmuxWorkspacePresence({
  strict,
  workspaceId,
  readAppleScript,
  recordedSessionLive,
}: {
  strict: Result<readonly CmuxWorkspaceSummary[], CmuxError>;
  workspaceId: string;
  readAppleScript: () => Result<CmuxAppleScriptInventory, CmuxAppleScriptError>;
  recordedSessionLive: () => Measured<boolean>;
}): CmuxWorkspacePresence {
  if (strict.isOk()) {
    return strict.value.some((workspace) => workspace.workspaceId === workspaceId)
      ? { kind: "listed" }
      : { kind: "absent" };
  }
  if (!cmuxRefusedThisProcess({ strict })) {
    return { kind: "unreadable", why: strict.error.message };
  }
  const inventory = readAppleScript();
  if (inventory.isErr()) {
    return { kind: "unreadable", why: `${REFUSED_PREFIX} ${inventory.error.message}` };
  }
  if (inventory.value.kind === "not-running") {
    return { kind: "unreadable", why: `${REFUSED_PREFIX} its AppleScript dictionary says cmux is not running` };
  }
  if (inventory.value.workspaceIds.includes(workspaceId)) {
    return { kind: "listed" };
  }
  const live = recordedSessionLive();
  if (!live.known) {
    return {
      kind: "unreadable",
      why: `${REFUSED_PREFIX} its AppleScript windows omit the workspace, but whether the chair's session still runs could not be measured: ${live.why}`,
    };
  }
  return live.value ? { kind: "listed" } : { kind: "absent" };
}

/**
 * The AppleScript inventory over the real `osascript`.
 *
 * @returns the inventory, or why it could not be read whole
 */
export function readRealCmuxAppleScriptInventory(): Result<CmuxAppleScriptInventory, CmuxAppleScriptError> {
  return readCmuxAppleScriptInventory({ run: runCmuxAppleScript });
}

/**
 * Whether a session runs, asked of every store's roster: running in ANY proves it, and a negative needs every roster
 * to answer one. Each plan runs under its own `CLAUDE_CONFIG_DIR`, so one store's registry alone says nothing of a
 * chair seated on another plan.
 *
 * @param rosters one roster per store, or why that store's could not be read
 * @param sessionId the session the pin record names
 * @returns whether it runs, or why that could not be measured
 */
export function sessionLivenessAcrossStores({
  rosters,
  sessionId,
}: {
  rosters: readonly Measured<SessionRoster>[];
  sessionId: string;
}): Measured<boolean> {
  if (rosters.length === 0) {
    return unmeasurable<boolean>({ why: "no Claude store was read, so no registry could say it ended" });
  }
  let unread: string | undefined;
  for (const roster of rosters) {
    const answer = sessionLiveness({ roster, sessionId });
    if (answer.known && answer.value) {
      return measured({ value: true });
    }
    if (!answer.known && unread === undefined) {
      unread = answer.why;
    }
  }
  if (unread !== undefined) {
    return unmeasurable<boolean>({ why: unread });
  }
  return measured({ value: false });
}

/**
 * One store's roster: none when its registry directory was never made, since no session ever ran there.
 *
 * @param storeDir a Claude config directory
 * @returns its roster, or why it could not be read
 */
function storeRoster({ storeDir }: { storeDir: string }): Measured<SessionRoster> {
  const sessionsDir = join(storeDir, "sessions");
  if (!existsSync(sessionsDir)) {
    return measured({ value: { blindSpots: [], liveIds: new Set<string>(), refused: [] } });
  }
  return discoverSessions({ sessionsDir });
}

/**
 * Every Claude plan's store directory. An install with no accounts file has no plan stores; a file that is there and
 * will not parse is a fact this read cannot step past, since a chair could be seated on a plan it hides.
 *
 * @param home the Slopweaver home whose Claude accounts file names the plans
 * @returns each plan's store directory, or why the file would not say
 */
function planStoreDirs({ home }: { home: string }): Result<readonly string[], string> {
  if (!existsSync(stateHomePaths({ home }).claudeAccountsJson)) {
    return ok([]);
  }
  const accounts = readAccountsFile({ home });
  if (accounts.isErr()) {
    return err(`the Claude plans could not be read: ${accounts.error.message}`);
  }
  return ok(accounts.value.map((account) => account.storeDir));
}

/**
 * Whether a pin record's session still runs on this machine, by the live-session registry of the default Claude store,
 * this process's `CLAUDE_CONFIG_DIR` and every plan's store, with a process check. A Codex thread is in no such
 * registry, so it is never measured.
 *
 * @param session the session the pin record names
 * @param home the Slopweaver home whose Claude accounts file names the plans' stores
 * @returns whether it runs, or why that could not be measured
 */
export function realRecordedSessionLiveness({
  session,
  home,
}: {
  session: { readonly host: string; readonly id: string };
  home: string;
}): Measured<boolean> {
  if (session.host !== "claude-code") {
    return unmeasurable<boolean>({ why: `a ${session.host} session is not in Claude Code's live-session registry` });
  }
  const planStores = planStoreDirs({ home });
  if (planStores.isErr()) {
    return unmeasurable<boolean>({ why: planStores.error });
  }
  const storeDirs = [...new Set([dirname(defaultSessionsDir()), claudeHomeDir(), ...planStores.value])];
  return sessionLivenessAcrossStores({
    rosters: storeDirs.map((storeDir) => storeRoster({ storeDir })),
    sessionId: session.id,
  });
}
