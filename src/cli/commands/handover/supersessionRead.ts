/**
 * The supervisor-supersession READ `handover reconcile` takes before it ranks the board: which `role: supervisor`
 * docs the recorded chair has already replaced, and what that means for a row's `ready`. The predicate is pure and
 * lives in `../../../handover/supervisorSupersession.ts`; this module opens what it needs — the supervisor pin record
 * and Claude Code's live session registry — so it cannot live there. `./reconcileRows.ts` applies it.
 */
import { join } from "node:path";

import { type HandoverDoc } from "../../../handover/doc.js";
import {
  type ChairRegistryRead,
  firstSeatedInstants,
  recordedChairSlug,
  type SupervisorSupersession,
  supersededSupervisorDocs,
} from "../../../handover/supervisorSupersession.js";
import { scanSessions } from "../../../sessions/liveSessionStore.js";
import type { SessionItem } from "../../../sessions/session.js";
import { readSupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { claudeHomeDir } from "../../../supervisor/chairRead.js";

/**
 * Claude Code's session registry, as the supersession read takes it: every session's id and directory, the files
 * that would not read, or why the directory itself would not list.
 *
 * @param claudeHome the resolved `~/.claude`
 * @returns the registry rows, or why it could not be read
 */
function chairRegistry({ claudeHome }: { claudeHome: string }): ChairRegistryRead {
  const scan = scanSessions({ sessionsDir: join(claudeHome, "sessions") });
  if (scan.unreadable !== undefined) {
    return { kind: "unread", why: scan.unreadable };
  }
  return {
    kind: "read",
    refused: scan.refused,
    sessions: scan.records.map((record) => ({ cwd: record.cwd, sessionId: record.sessionId })),
  };
}

/**
 * Which supervisor chairs the recorded one has already replaced.
 *
 * Read ONCE, before the board is ranked, because the answer decides a row's `ready`. The current chair is the
 * session the supervisor pin record names, read STRICTLY, and its doc is the directory the session registry names
 * for it. When either cannot say, this reports an empty set with a named `unresolved` reason rather than inventing
 * one — a failed read is not evidence, exactly as `./reconcileRun.ts`'s own fleet-source fallback already argues.
 * What that unknown MEANS for a row is {@link supersededFor}'s decision, and it is not "nothing is superseded".
 *
 * @param docs every doc the board scan found
 * @param home the state home holding the supervisor pin record
 * @param sessions the folded session ledger, `./reconcileRows.ts`'s `ledgerSessions`
 * @returns the superseded slugs, or an empty set naming why none could be judged
 */
export function supersessionOf({
  docs,
  home,
  sessions,
}: {
  docs: readonly HandoverDoc[];
  home: string;
  sessions: readonly SessionItem[];
}): SupervisorSupersession {
  return supersededSupervisorDocs({
    chair: recordedChairSlug({
      disposition: readSupervisorPinDisposition({ home }),
      registry: chairRegistry({ claudeHome: claudeHomeDir() }),
    }),
    docs: docs.map((doc) => ({ role: doc.role, slug: doc.slug })),
    seatedIso: firstSeatedInstants({ sessions }),
  });
}

/**
 * Whether this doc must be treated as a chair a later one replaced.
 *
 * An UNRESOLVED read is not a no. When the recorded chair's doc could not be named, WHICH chairs are retired is
 * unknown — and a `role: supervisor` doc sits in `RUN NOW` for ever whether it is the current chair or a retired
 * one, so answering "not superseded" offers a possibly-dead chair as the most urgent startable row on the board.
 * Found by an adversarial review pass: a superseded chair reached both `top` and `starving` on a tick where
 * the chair read failed. Every chair is held for that tick instead, which costs one row's availability and
 * cannot spawn a second chair (`../../../handover/supervisorSupersession.ts` carries that incident).
 *
 * @param doc the row's own doc, read for its `role`
 * @param supersession what {@link supersessionOf} decided
 * @returns true when the row may not be offered as startable
 */
export function supersededFor({
  doc,
  supersession,
}: {
  doc: HandoverDoc;
  supersession: SupervisorSupersession;
}): boolean {
  if (supersession.superseded.has(doc.slug)) {
    return true;
  }
  return supersession.unresolved !== undefined && doc.role === "supervisor";
}

/**
 * The one line that says what the supervisor-supersession read did, so neither of its two zeros is silent.
 *
 * @param supersession what {@link supersessionOf} decided
 * @returns the line to print, or `undefined` when there is nothing to say
 */
export function supersessionLine({ supersession }: { supersession: SupervisorSupersession }): string | undefined {
  if (supersession.unresolved !== undefined) {
    return `(EVERY supervisor chair doc is held rather than ready — ${supersession.unresolved}, so which of them a later chair retired cannot be judged.)`;
  }
  if (supersession.superseded.size === 0) {
    return undefined;
  }
  return `(${String(supersession.superseded.size)} retired supervisor chair doc(s) excluded from ready — the pin record names a later chair.)`;
}
