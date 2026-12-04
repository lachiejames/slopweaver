/**
 * Which watch row is the supervisor — pure, decided from the pin record's SESSION alone (`../supervisor/authority.ts`),
 * never from cmux's pin or title, and never by comparing a workspace id. The rows themselves are `./watchReport.ts`'s.
 */
import { decideSupervisor } from "../supervisor/authority.js";
import type { SupervisorSession } from "../supervisor/session.js";
import type { SupervisorPinDisposition } from "./supervisorPinStore.js";
import type { SessionWatchRow } from "./watchReport.js";

/** cmux's hook-payload prefix for each visible host's session id, and the host it names. */
const HOOK_ID_PREFIXES: readonly { readonly prefix: string; readonly host: SupervisorSession["host"] }[] = [
  { host: "claude-code", prefix: "claude-" },
  { host: "codex", prefix: "codex-" },
];

/** The agent CLI names a hook's `agentSource` carries, and the visible host each one is. */
const HOOK_SOURCE_HOSTS: ReadonlyMap<string, SupervisorSession["host"]> = new Map([
  ["claude", "claude-code"],
  ["codex", "codex"],
]);

/**
 * The vendor session a watch row's hooks named: cmux's `claude-`/`codex-` prefix says the host and is stripped, else
 * the row's host says it of a bare id. `undefined` when the row carries no id, or a bare id under no known host —
 * a uuid alone does not say whose it is.
 *
 * @param row the watch row
 * @returns the host and bare id, or `undefined`
 */
export function watchRowSession({ row }: { row: SessionWatchRow }): SupervisorSession | undefined {
  const id = row.sessionId?.trim();
  if (id === undefined || id === "") {
    return undefined;
  }
  const prefixed = HOOK_ID_PREFIXES.find(({ prefix }) => id.startsWith(prefix));
  if (prefixed !== undefined) {
    return { host: prefixed.host, id: id.slice(prefixed.prefix.length) };
  }
  if (row.host === undefined) {
    return undefined;
  }
  const host = HOOK_SOURCE_HOSTS.get(row.host);
  if (host === undefined) {
    return undefined;
  }
  return { host, id };
}

/**
 * Mark which row is the supervisor: the one whose session the pin record names, decided by `decideSupervisor`. With
 * no record nobody is, so every row is `false` whatever cmux's pin and title show; a record that will not read leaves
 * every row `undefined`, as does a row carrying no session to match a record against. A workspace id is never compared
 * — a restored cmux workspace with a fresh session in it is an ordinary row — and an app-hosted chair is marked
 * wherever the report carries a row for its session.
 *
 * @param rows the rows the report keeps
 * @param disposition the supervisor pin record, read strictly so an unreadable one is never taken for absence
 * @returns the rows, each carrying whether it is the supervisor
 */
export function withSupervisorMarked({
  rows,
  disposition,
}: {
  rows: readonly SessionWatchRow[];
  disposition: SupervisorPinDisposition;
}): readonly SessionWatchRow[] {
  return rows.map((row): SessionWatchRow => ({ ...row, manager: managerOf({ disposition, row }) }));
}

/** One row's supervisor mark: true for the recorded session, false for another, `undefined` when it cannot be told. */
function managerOf({
  disposition,
  row,
}: {
  disposition: SupervisorPinDisposition;
  row: SessionWatchRow;
}): boolean | undefined {
  const session = watchRowSession({ row });
  if (session === undefined) {
    return decideSupervisor({ candidate: { kind: "not-asked" }, disposition }).kind === "nobody" ? false : undefined;
  }
  const authority = decideSupervisor({ candidate: { kind: "session", session }, disposition });
  if (authority.kind === "unresolved") {
    return undefined;
  }
  return authority.kind === "held" && authority.relation === "same-session";
}
