/**
 * A RE-RECORD: the deliberate bare `slopweaver cmux pin`, run from the place the supervisor pin record names, by a
 * session whose id is not the one recorded there. It is the path a chair whose id changed in place takes — a `/clear`,
 * or a resume that forks the id — and the chair gate already names it (`../cli/commands/supervisor/chairGateRecorded.ts`'s
 * `RERECORD_CHAIR_COMMAND`).
 *
 * It is NOT a takeover. The seat does not move between two holders: the session id at the recorded location changes,
 * and the record follows it. So it is refused whenever the recorded session is still running anywhere other than this
 * caller's own process tree — that would be a second live chair, which only a takeover may replace — and whenever that
 * cannot be measured, because a liveness nobody can read is never taken for a dead one. Only a pin verb, under the
 * supervisor-pin lock, ever performs one; no read does.
 *
 * Pure: the shell reads the registry, the process table and the record, and hands them here.
 */
import { err, ok, type Result } from "#lib/result.js";
import type { SessionRecord } from "../sessions/liveSessions.js";
import type { VisibleSupervisorSession } from "./session.js";

/** Whether the recorded session still runs somewhere other than the caller's own process tree. */
export type RecordedSessionLiveness =
  | { readonly kind: "gone" }
  | { readonly kind: "alive"; readonly pid: number }
  | { readonly kind: "unmeasured"; readonly why: string };

/** The recorded session is still running elsewhere, so replacing it would seat a second chair. */
interface RecordedSessionAliveError {
  readonly code: "RECORDED_SESSION_ALIVE";
  readonly message: string;
}

/** Whether the recorded session still runs could not be measured, so it is not taken for gone. */
interface RecordedSessionUnmeasuredError {
  readonly code: "RECORDED_SESSION_UNMEASURED";
  readonly message: string;
}

/** Why a re-record was refused. */
export type ReRecordError = RecordedSessionAliveError | RecordedSessionUnmeasuredError;

/**
 * How a visible session reads in a re-record line: its host named, so both kinds are on the journal.
 *
 * @param session the session to name
 * @returns `Claude Code session <id>` or `Codex thread <id>`
 */
export function sessionKindLabel({ session }: { session: VisibleSupervisorSession }): string {
  return session.host === "codex" ? `Codex thread ${session.id}` : `Claude Code session ${session.id}`;
}

/** Each {@link ReRecordError}, built with its message. */
export const ReRecordErrors = {
  alive: ({ from, pid }: { from: VisibleSupervisorSession; pid: number }): ReRecordError => ({
    code: "RECORDED_SESSION_ALIVE",
    message:
      `the supervisor pin record names ${sessionKindLabel({ session: from })}, which is still running (pid ` +
      `${String(pid)}) outside this session, so re-recording here would seat a second chair — the seat moves ` +
      "between two live sessions only by `slopweaver cmux takeover`",
  }),
  unmeasured: ({ from, why }: { from: VisibleSupervisorSession; why: string }): ReRecordError => ({
    code: "RECORDED_SESSION_UNMEASURED",
    message:
      `the supervisor pin record names ${sessionKindLabel({ session: from })}, and whether it still runs could ` +
      `not be measured (${why}), so it is not re-recorded to this session — take over with \`slopweaver cmux takeover\` instead`,
  }),
} as const;

/**
 * Whether the recorded session still runs elsewhere, off one registry read.
 *
 * A Codex thread has no session registry to read, so its liveness is never measured here. A Claude Code session is
 * alive when a registry record carrying its id is bound to the process running on its pid now
 * (`../fleet/liveSeat.ts`'s `liveSeatsFromScan`) and that pid is not one of the caller's own ancestors: a chair whose
 * id changed in place still runs the same process, and Claude Code may leave the old id on it.
 *
 * @param session the session the record names
 * @param live every registry record bound to its running process, or why the registry or process table would not say
 * @param ownPids the caller's own process and every ancestor of it
 * @returns gone, alive with the pid it runs on, or why it could not be measured
 */
export function recordedSessionLivenessOf({
  session,
  live,
  ownPids,
}: {
  session: VisibleSupervisorSession;
  live: Result<readonly SessionRecord[], string>;
  ownPids: ReadonlySet<number>;
}): RecordedSessionLiveness {
  if (session.host === "codex") {
    return { kind: "unmeasured", why: "a Codex thread has no session registry to read its liveness from" };
  }
  if (live.isErr()) {
    return { kind: "unmeasured", why: live.error };
  }
  const elsewhere = live.value.find((record) => record.sessionId === session.id && !ownPids.has(record.pid));
  return elsewhere === undefined ? { kind: "gone" } : { kind: "alive", pid: elsewhere.pid };
}

/**
 * Every pid from one process up through its ancestors, off one process table read.
 *
 * @param rows every process's pid and parent pid
 * @param pid the process to start from
 * @returns the pid and each ancestor's, stopping at a pid the table does not hold or a cycle
 */
export function ancestorPids({
  rows,
  pid,
}: {
  rows: readonly { readonly pid: number; readonly ppid: number }[];
  pid: number;
}): ReadonlySet<number> {
  const parentOf = new Map(rows.map((row) => [row.pid, row.ppid] as const));
  const seen = new Set<number>();
  let current: number | undefined = pid;
  while (current !== undefined && current > 0 && !seen.has(current)) {
    seen.add(current);
    current = parentOf.get(current);
  }
  return seen;
}

/**
 * Whether a re-record may go ahead: only when the recorded session is measured gone.
 *
 * @param from the session the record names now
 * @param liveness whether it still runs elsewhere
 * @returns ok to rewrite the record, or the refusal naming why not
 */
export function reRecordVerdict({
  from,
  liveness,
}: {
  from: VisibleSupervisorSession;
  liveness: RecordedSessionLiveness;
}): Result<void, ReRecordError> {
  if (liveness.kind === "alive") {
    return err(ReRecordErrors.alive({ from, pid: liveness.pid }));
  }
  if (liveness.kind === "unmeasured") {
    return err(ReRecordErrors.unmeasured({ from, why: liveness.why }));
  }
  return ok(undefined);
}

/**
 * The line a re-record prints, naming both sessions and their hosts, and that it was no takeover.
 *
 * @param from the session the record named
 * @param to the caller, which it names now
 * @param where the recorded location: a workspace ref or `app:<id>`
 * @returns the one line
 */
export function reRecordLine({
  from,
  to,
  where,
}: {
  from: VisibleSupervisorSession;
  to: VisibleSupervisorSession;
  where: string;
}): string {
  return (
    `re-recorded the supervisor at ${where} from ${sessionKindLabel({ session: from })} to ` +
    `${sessionKindLabel({ session: to })} — the same seat under a new session id, not a takeover`
  );
}
