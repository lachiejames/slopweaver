/**
 * The effectful edge of the chair gate: find the session the supervisor pin record names, locate it, and read the tail
 * of its transcript.
 *
 * The record decides who the chair is (`./authority.ts`'s `decideSupervisor`); nothing else does. No record is nobody,
 * so nothing in a pinned, titled cmux workspace is judged as the chair then. A cmux record's `workspaceId` LOCATES the
 * workspace to walk — its process tree, joined to Claude Code's own session registry (`~/.claude/sessions/<pid>.json`)
 * by pid — and only the live session whose id equals the record's is the chair. A workspace id can outlive the chair
 * that ran in it (a `/clear`, a forked resume, a restored workspace with a fresh shell), so another session found there
 * is never judged as the chair. cmux's `pinned` flag and the `/slopweaver:supervisor` title are display and are not
 * read here at all.
 *
 * Only the tail is read: the newest assistant turn is what decides, and `DEPTH_TAIL_BYTES` is the margin `session
 * depth` measured for finding one. The registry join is `./chairRecords.ts` and the record decision
 * `./recordedChairTarget.ts`; this file is the cmux walk and the caller's own read. Routing by the supervisor-pin
 * record, the desktop app's arm and calling a recorded chair gone are `./chairReadForPin.ts`.
 *
 * Every judgement is in `./chairModel.ts` and `./chairGate.ts`.
 */
import { homedir } from "node:os";
import { join } from "node:path";

import type { CmuxError } from "../cmux/errors.js";
import { readProcessStarts } from "../fleet/processStarts.js";
import { type CmuxHostSurface, withCmuxSessionHost } from "../sessionHarness/cmuxHost.js";
import type { SessionHarnessError } from "../sessionHarness/errors.js";
import { reportedTabPids } from "../sessions/liveInTab.js";
import { readTail, transcriptPathFor } from "../sessions/liveSessionStore.js";
import { type ClaudeCmuxSupervisorPin, supervisorPinLabel } from "../sessions/supervisorPin.js";
import { readSupervisorPinDisposition, type SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { DEPTH_TAIL_BYTES } from "../sessions/tokenDepth.js";
import type { CallerChairReading, ChairRead, ChairSessionReading, ChairUnresolvedCause } from "./chairGate.js";
import { judgeChairTranscript } from "./chairModel.js";
import {
  type ChairSessionIds,
  type ReadProcessStarts,
  readBoundChairSessionIds,
  readBoundChairSessions,
} from "./chairRecords.js";
import {
  callerPinBinding,
  recordedChairNotLive,
  recordedChairSessions,
  recordedChairTarget,
} from "./recordedChairTarget.js";

/**
 * Claude Code's own config directory: `CLAUDE_CONFIG_DIR` when set, else `~/.claude`.
 *
 * The variable moves the session registry with it — MEASURED on Claude Code
 * 2.1.289: a seat booted with `CLAUDE_CONFIG_DIR=<dir>` wrote `<dir>/sessions/<pid>.json` and nothing under
 * `~/.claude/sessions`, so a reader pinned to `~/.claude` called that live seat dead (`cmux reseat` refused it
 * `NO_LIVE_SESSION`). Fleet seats are booted without it, so for them this is `~/.claude` exactly as before.
 *
 * @returns its absolute path
 */
export function claudeHomeDir(): string {
  const configured = process.env["CLAUDE_CONFIG_DIR"];
  if (configured !== undefined && configured.trim() !== "") {
    return configured.trim();
  }
  return join(homedir(), ".claude");
}

/**
 * Judge the CALLER's own Claude session by its id, through its transcript alone — no cmux call, no registry.
 *
 * The chair gate's read when cmux itself does not answer (`./chairGate.ts` § "When cmux does not answer"): the
 * recorded workspace cannot be walked then, but the session asking can still be read, because Claude Code hands
 * it its own id and the transcript is a file. The supervisor-pin record is what binds that id to the chair.
 *
 * @param sessionId the caller's `CLAUDE_CODE_SESSION_ID`
 * @param claudeHome the resolved `~/.claude`
 * @param disposition the supervisor-pin record, read strictly so an unreadable one is never taken for no record
 * @returns the caller's verdict, unreadable when no transcript was found or it would not read, and whether the pin
 *   record names it
 */
export function readCallerChairSession({
  sessionId,
  claudeHome,
  disposition,
}: {
  sessionId: string;
  claudeHome: string;
  disposition: SupervisorPinDisposition;
}): CallerChairReading {
  const binding = callerPinBinding({ disposition, sessionId });
  const path = transcriptPathFor({ projectsDir: join(claudeHome, "projects"), sessionId });
  if (path === undefined) {
    return {
      pin: binding,
      sessionId,
      verdict: { kind: "unreadable", why: "no transcript was found for this session" },
    };
  }
  try {
    return {
      pin: binding,
      sessionId,
      verdict: judgeChairTranscript({ text: readTail({ maxBytes: DEPTH_TAIL_BYTES, path }) }),
    };
  } catch (error: unknown) {
    return {
      pin: binding,
      sessionId,
      verdict: { kind: "unreadable", why: `its transcript could not be read (${String(error)})` },
    };
  }
}

/** The recorded workspace and every pid cmux reports for it, attributed or listed, or why there was none to read. */
type RecordedChairPids =
  | {
      readonly kind: "resolved";
      readonly workspaceId: string;
      readonly workspaceCwd: string;
      readonly pids: readonly number[];
    }
  | { readonly kind: "unresolved"; readonly cause: ChairUnresolvedCause; readonly why: string };

/**
 * Whether a failed cmux call was SILENCE or an answer.
 *
 * Only a timeout or an unreachable socket is cmux not answering. An error frame, a malformed reply or a
 * transient screen-read refusal is cmux answering, so the chair stays unresolved for a reason the caller's own
 * transcript cannot stand in for. A harness failure (the inventory, read through the seam) carries cmux's own
 * code as `causeCode`, so the same two codes decide it.
 *
 * @param error the cmux call's, or the harness's, typed failure
 * @returns the unresolved read's cause
 */
function unresolvedCauseOf({ error }: { error: CmuxError | SessionHarnessError }): ChairUnresolvedCause {
  let code: string = error.code;
  if (error.code === "HARNESS_UNAVAILABLE" || error.code === "HARNESS_OPERATION_FAILED") {
    code = error.causeCode;
  }
  if (code === "TIMEOUT" || code === "SOCKET_UNAVAILABLE") {
    return "cmux-unanswered";
  }
  return "cmux-error";
}

/**
 * Locate the workspace a cmux record names and read its pids through the two cmux calls it needs — the walk every
 * chair read shares, whatever it then asks of the sessions it finds.
 *
 * The workspace is found by the record's `workspaceId` alone; its `pinned` flag and title are never read. The pids
 * are every one cmux REPORTED for the tab, attributed or listed (`reportedTabPids`): cmux 0.65.2 can attribute nothing
 * to a tab whose session runs and list its processes in `unattributed_tty_process_pids` instead. MEASURED
 * (`SLOPWEAVER_ALLOW_RAW=1 cmux rpc system.top '{"include_processes":true,"workspace_id":"<pinned ref>"}'`): the
 * pinned chair read `processes: []` and listed `[login, -zsh, -zsh, claude, trajectory]`, the chair's own pid among
 * them, so the attributed tree alone printed "chair plan UNREAD" on every gauge and tick while it ran. A listed
 * `login` or shell joins no registry record, so only Claude sessions survive.
 *
 * @param client the cmux workspace listing and workspace-top calls
 * @param pin the cmux record whose workspace to walk
 * @returns the recorded workspace and its pids, or why there was none to read
 */
async function readRecordedPidsThrough({
  client,
  pin,
}: {
  client: Pick<CmuxHostSurface, "listWorkspaces" | "workspaceTop">;
  pin: ClaudeCmuxSupervisorPin;
}): Promise<RecordedChairPids> {
  const listed = await client.listWorkspaces();
  if (listed.isErr()) {
    return {
      cause: unresolvedCauseOf({ error: listed.error }),
      kind: "unresolved",
      why: `cmux workspaces could not be listed (${listed.error.message})`,
    };
  }
  const located = listed.value.find((workspace) => workspace.workspaceId === pin.workspaceId);
  if (located === undefined) {
    return {
      cause: "chair-host-unmeasured",
      kind: "unresolved",
      why: `the supervisor pin record names workspace ${pin.workspaceRef} (${pin.workspaceId}), which cmux does not list, so the recorded chair session ${pin.session.id} could not be located`,
    };
  }
  const top = await client.workspaceTop({ workspaceId: located.workspaceId });
  if (top.isErr()) {
    return {
      cause: unresolvedCauseOf({ error: top.error }),
      kind: "unresolved",
      why: `the recorded chair's workspace process tree could not be read (${top.error.message})`,
    };
  }
  return {
    kind: "resolved",
    pids: [...reportedTabPids({ report: top.value })],
    workspaceCwd: located.currentDirectory,
    workspaceId: located.workspaceId,
  };
}

/**
 * Read the recorded cmux chair through the two cmux calls it needs — split from the connection so a test passes a
 * plain fake client.
 *
 * Only the session whose id the record names is judged. When it is not live in the located workspace the read is
 * unresolved (`chair-host-unmeasured`), naming what is live there instead, so the gate refuses rather than judging a
 * stranger in the chair's old workspace.
 *
 * @param client the cmux workspace listing and workspace-top calls
 * @param claudeHome the resolved `~/.claude`
 * @param readStarts the process table's start stamp per pid, read once the workspace resolves; `readProcessStarts`
 *   in production, a plain fake in a test
 * @param pin the cmux record naming the chair's session and the workspace that locates it
 * @returns the recorded session and its verdict, or why it could not be read
 */
export async function readChairThrough({
  client,
  claudeHome,
  readStarts,
  pin,
}: {
  client: Pick<CmuxHostSurface, "listWorkspaces" | "workspaceTop">;
  claudeHome: string;
  readStarts: ReadProcessStarts;
  pin: ClaudeCmuxSupervisorPin;
}): Promise<ChairRead> {
  const located = await readRecordedPidsThrough({ client, pin });
  if (located.kind === "unresolved") {
    return located;
  }
  const judged = readBoundChairSessions({ claudeHome, pids: located.pids, readStarts });
  if (judged.kind === "unresolved") {
    return judged;
  }
  const chair: readonly ChairSessionReading[] = recordedChairSessions({ pin, sessions: judged.sessions });
  if (chair.length === 0) {
    return {
      cause: "chair-host-unmeasured",
      kind: "unresolved",
      why: recordedChairNotLive({ liveSessionIds: judged.sessions.map((reading) => reading.sessionId), pin }),
    };
  }
  return {
    directory: located.workspaceCwd,
    kind: "resolved",
    location: { kind: "cmux", workspaceId: located.workspaceId },
    sessions: chair,
  };
}

/**
 * List the recorded chair's live Claude session by id and pid through a plain cmux client — split from the
 * connection so a test passes a fake.
 *
 * @param client the cmux workspace listing and workspace-top calls
 * @param claudeHome the resolved `~/.claude`
 * @param readStarts the process table's start stamp per pid
 * @param pin the cmux record naming the chair's session and the workspace that locates it
 * @returns the recorded session, or why it could not be listed
 */
export async function readRecordedChairSessionIdsThrough({
  client,
  claudeHome,
  readStarts,
  pin,
}: {
  client: Pick<CmuxHostSurface, "listWorkspaces" | "workspaceTop">;
  claudeHome: string;
  readStarts: ReadProcessStarts;
  pin: ClaudeCmuxSupervisorPin;
}): Promise<ChairSessionIds> {
  const located = await readRecordedPidsThrough({ client, pin });
  if (located.kind === "unresolved") {
    return { kind: "unresolved", why: located.why };
  }
  const listed = readBoundChairSessionIds({ claudeHome, pids: located.pids, readStarts });
  if (listed.kind === "unresolved") {
    return listed;
  }
  const chair = recordedChairSessions({ pin, sessions: listed.sessions });
  if (chair.length === 0) {
    return {
      kind: "unresolved",
      why: recordedChairNotLive({ liveSessionIds: listed.sessions.map((session) => session.sessionId), pin }),
    };
  }
  return { kind: "resolved", sessions: chair };
}

/**
 * List the recorded chair's live Claude session over one cmux connection, for a reader that needs its pid rather
 * than its transcript — `claude gauge`'s chair mark reads the process, never the model.
 *
 * The pin record alone names the chair: no record, an unreadable one, a Codex thread, or a session the desktop app
 * hosts (which names no pid this process could read) is unread, never resolved, and cmux is not asked then.
 *
 * @param claudeHome the resolved `~/.claude`
 * @param home the Slopweaver home whose pin record names the chair
 * @returns the session, or why the chair could not be read
 */
export async function readPinnedChairSessionIds({
  claudeHome,
  home,
}: {
  claudeHome: string;
  home: string;
}): Promise<ChairSessionIds> {
  const target = recordedChairTarget({ disposition: readSupervisorPinDisposition({ home }) });
  if (target.kind === "unresolved") {
    return { kind: "unresolved", why: target.why };
  }
  if (target.kind === "app") {
    return {
      kind: "unresolved",
      why: `the recorded chair ${supervisorPinLabel({ pin: target.pin })} is a session the desktop app hosts, which names no pid this process can read`,
    };
  }
  const { pin } = target;
  try {
    return await withCmuxSessionHost<ChairSessionIds>({
      body: ({ host: client }) =>
        readRecordedChairSessionIdsThrough({ claudeHome, client, pin, readStarts: readProcessStarts }),
    });
  } catch (error: unknown) {
    return { kind: "unresolved", why: `cmux could not be reached (${String(error)})` };
  }
}
