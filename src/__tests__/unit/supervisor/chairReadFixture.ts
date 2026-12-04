/**
 * The throwaway `~/.claude`, the frozen chair transcript and the recorded chair `chairRead.test.ts` and
 * `chairReadRecorded.test.ts` both read. Each file removes what it minted, from {@link mintedClaudeHomes}, after each
 * test.
 */
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { SUPERVISOR_WORKSPACE_TITLE } from "../../../cmux/supervisorWorkspace.js";
import type { ClaudeCmuxSupervisorPin } from "../../../sessions/supervisorPin.js";

/** Every temp `~/.claude` {@link claudeHome} minted, for the importing file to remove after each test. */
export const mintedClaudeHomes: string[] = [];

/**
 * A throwaway `~/.claude` with the registry files and transcripts the caller names.
 *
 * @param sessions each registered session: its pid, id, and the transcript to copy in when it has one
 * @returns the directory
 */
export function claudeHome({
  sessions,
}: {
  sessions: readonly { pid: number; sessionId: string; transcript?: string; procStart?: string }[];
}): string {
  const dir = mkdtempSync(join(tmpdir(), "chair-read-"));
  mintedClaudeHomes.push(dir);
  mkdirSync(join(dir, "sessions"));
  mkdirSync(join(dir, "projects", "-wt-fresh-supervisor-handoff-9271"), { recursive: true });
  for (const session of sessions) {
    writeFileSync(
      join(dir, "sessions", `${String(session.pid)}.json`),
      JSON.stringify({ pid: session.pid, procStart: session.procStart, sessionId: session.sessionId }),
    );
    if (session.transcript !== undefined) {
      copyFileSync(
        session.transcript,
        join(dir, "projects", "-wt-fresh-supervisor-handoff-9271", `${session.sessionId}.jsonl`),
      );
    }
  }
  return dir;
}

/** The frozen, field-trimmed transcript of the chair a safeguard fallback reseated on Opus. */
export const FIXTURE = join(import.meta.dirname, "../../fixtures/supervisor/chair-fallback-a0000023.jsonl");

/** A process start stamp as `TZ=UTC LC_ALL=C ps -o lstart=` prints it and Claude Code records it as `procStart`. */
export const STAMP = "Wed Nov  4 10:00:00 2026";

/**
 * A process table in which each named pid runs the process that started at {@link STAMP}.
 *
 * @param pids the running pids
 * @returns the start stamp per pid
 */
export function startsOf(...pids: number[]): ReadonlyMap<number, string> {
  return new Map(pids.map((pid) => [pid, STAMP]));
}

/**
 * One cmux workspace, pinned and titled as the supervisor's when the caller says so.
 *
 * @param id the workspace id, which its ref and directory are built from
 * @param pinned whether cmux shows it pinned
 * @returns the workspace summary
 */
export function workspace({ id, pinned }: { id: string; pinned: boolean }): CmuxWorkspaceSummary {
  return {
    currentDirectory: `/wt/${id}`,
    description: undefined,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned,
    selected: false,
    title: SUPERVISOR_WORKSPACE_TITLE,
    windowId: "w1",
    workspaceId: id,
    workspaceRef: `workspace:${id}`,
  };
}

/** The reseated chair's own session id, whose frozen transcript is {@link FIXTURE}. */
export const CHAIR_ID = "a0000023-0000-4000-8000-000000000026";

/** A cmux record naming the reseated chair in workspace 177. */
export const CHAIR_PIN: ClaudeCmuxSupervisorPin = {
  pinnedAtIso: "2026-09-15T19:00:00.000Z",
  session: { host: "claude-code", id: CHAIR_ID },
  workspaceId: "177",
  workspaceRef: "workspace:177",
};

/** A supervisor-pin record as `cmux pin` writes it. */
export const PIN = {
  session: { host: "claude-code", id: "a0000014-0000-4000-8000-000000000015" } as const,
  pinnedAtIso: "2026-10-11T03:00:00.000Z",
  workspaceId: "ws-uuid-936",
  workspaceRef: "workspace:936",
};
