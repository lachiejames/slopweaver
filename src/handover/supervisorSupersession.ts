/**
 * Which `role: supervisor` handover docs a LATER chair has already superseded — the reason a retired
 * supervisor's doc stops being work anybody can pick up.
 *
 * ## The defect this closes
 *
 * A supervisor chair is booted from a one-time `fresh-supervisor-handoff-N` doc, and nothing ever recorded
 * that doc's ending. `handover settle` refuses a DOC row outright (`../cli/commands/handover/settleRowRun.ts`
 * — "only an ask row is settled this way"), and `cmux takeover` closed the predecessor's WORKSPACE while
 * writing nothing to its board row. So a retired chair's doc kept `status: ready`, its reaped cycle read as a
 * closed historical one, and `../cli/commands/handover/reconcileRun.ts` placed it in `RUN NOW` — which is
 * exactly `ready`. MEASURED on the live board: **177** such docs, fresh-handoff slugs numbered from 99 up
 * through 291, against 33 already `done`. Repro:
 *
 * ```bash
 * cd "$SLOPWEAVER_HOME/handovers" && for f in fresh-supervisor-handoff*.md; do \
 *   echo "$(grep -m1 '^status:' "$f")|$(grep -m1 '^role:' "$f")"; done | sort | uniq -c
 * ```
 *
 * A fill read that `ready` list and SPAWNED a superseded chair's doc on Opus into
 * `workspace:150` — a second supervisor chair, which the real chair closed 45 seconds later. That is the
 * harm: not a stale row, a duplicate chair.
 *
 * ## Why "older than the CURRENT chair" rather than "seated and not current"
 *
 * The simpler rule needs no ordering at all and is wrong. A chair that dies ten minutes into its shift leaves
 * a doc that is seated and no longer current — and that doc MUST stay runnable, because re-seating it is
 * precisely what has to happen next. Ordering against the current chair keeps that row available while
 * retiring every genuine predecessor.
 *
 * ## The current chair is the session the pin RECORD names
 *
 * The supervisor is the visible vendor session `../sessions/supervisorPinStore.ts`'s record names, decided by
 * `../supervisor/authority.ts`'s `decideSupervisor` and nothing else: cmux's `pinned` flag and the
 * `/slopweaver:supervisor` title are display, and cmux restores both onto a fresh shell with no chair behind it.
 * The doc that session drives is the basename of the directory it runs in — `slopweaver worktree create <slug>`
 * put it there — read off Claude Code's own session registry (`~/.claude/sessions/<pid>.json`), which names each
 * session's id beside its `cwd`, so the directory is the recorded session's own rather than a workspace's. No
 * record, an unreadable one, a Codex chair (whose directory nothing here reads), or a recorded session the
 * registry does not name is UNRESOLVED: nothing is superseded and the caller holds every chair doc.
 *
 * ## The seating instant comes from the SESSION ledger, and it is the FIRST spawn
 *
 * `../sessions/session.ts`'s `spawned` event carries the handover `slug` explicitly and is written by `cmux
 * spawn` at the moment a chair is seated, so it is the fact rather than a filename convention — and it is one
 * file read for the whole board, where a run journal would be one open per doc.
 *
 * Taking the LAST spawn instead of the first would exonerate the very row this module exists for.
 * That doc carries TWO `spawned` rows in the live ledger — one
 * for the real chair on `workspace:106`, and one for the errant fill on
 * `workspace:150` — and the second is LATER than the then-current chair's own seating. `foldSessions` deliberately
 * returns one row per spawn, so the minimum over rows sharing a slug is the seating that counts.
 *
 * ## What this deliberately does not do
 *
 * It does not reach `../handover/boardEvidence.ts`, so `handover list` and `cmux spawn` still read a
 * superseded chair's doc the old way. Two reasons: `ownEvidence` is pure over one doc's own status, probes
 * and journal, and this predicate needs the pin record and the live session registry, which that layer has no
 * way to read; and every
 * standing doc is swept with a real `closed` row event in the same change, so the board readers are correct
 * without a second derivation. This is the tripwire for a chair that retires WITHOUT a takeover, not the
 * primary mechanism — see doctrine rule 3 on why one well-placed tripwire beats two half-placed ones.
 *
 * Pure: a pin disposition, registry rows, docs and instants in, a set out. No filesystem, no socket, no clock.
 */

import { basename } from "node:path";

import type { SessionRole } from "../cmux/role.js";
import type { SessionItem } from "../sessions/session.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { decideSupervisor, isSupervisorSession } from "../supervisor/authority.js";
import { supervisorSessionLabel } from "../supervisor/session.js";

/** The two fields of a board doc this decision reads — never the whole {@link ../handover/doc.js} shape. */
export interface SupervisorDocRow {
  readonly slug: string;
  /** The doc's declared `role:`, which is what makes it a chair's doc rather than ordinary work. */
  readonly role: SessionRole | undefined;
}

/** Claude Code's session registry as this decision reads it: each session's id and the directory it runs in. */
export type ChairRegistryRead =
  | {
      readonly kind: "read";
      readonly sessions: readonly { readonly sessionId: string; readonly cwd: string }[];
      /** The registry files that would not read, any of which could be the recorded chair's. */
      readonly refused: readonly string[];
    }
  | { readonly kind: "unread"; readonly why: string };

/** The doc slug the recorded chair is driving, or why it could not be named. */
export type RecordedChairSlug =
  { readonly kind: "resolved"; readonly slug: string } | { readonly kind: "unresolved"; readonly why: string };

/** Which supervisor docs a later chair retired, and — when none could be judged — why not. */
export interface SupervisorSupersession {
  /** The slugs a later chair superseded. Never includes the current chair's own doc. */
  readonly superseded: ReadonlySet<string>;
  /**
   * Why nothing was judged, when nothing was.
   *
   * An empty set has two meanings a caller must be able to tell apart — "no chair is superseded" and "I could
   * not look" — and a silent zero reads as the first while being the second. `../cli/commands/handover/reconcileRun.ts`
   * makes the same argument about its own cmux fallback.
   */
  readonly unresolved: string | undefined;
}

/**
 * The handover slug of the doc the recorded supervisor session is driving.
 *
 * WHO the chair is comes from `decideSupervisor` over the strict pin record; the slug is the basename of that
 * session's own working directory as the Claude session registry names it — `slopweaver worktree create <slug>`
 * is what put it there. A registry row counts only when `isSupervisorSession` says the record names it, so a
 * session in the chair's old workspace, or one sharing its id under another host, never stands in for it.
 *
 * Two registry rows for the recorded session in two DIFFERENT directories are ambiguous rather than a reason to
 * pick one, and a recorded session no readable row names is unlocated while any file refused to read: either
 * yields unresolved, and the caller reports that it could not look.
 *
 * @param disposition the supervisor pin record, read strictly so an unreadable one is never taken for absence
 * @param registry the Claude session registry's rows, or why it would not read
 * @returns the recorded chair's slug, or why none could be named
 */
export function recordedChairSlug({
  disposition,
  registry,
}: {
  disposition: SupervisorPinDisposition;
  registry: ChairRegistryRead;
}): RecordedChairSlug {
  const authority = decideSupervisor({ candidate: { kind: "not-asked" }, disposition });
  if (authority.kind === "nobody") {
    return { kind: "unresolved", why: "no supervisor pin record names a chair, so no chair could be ordered against" };
  }
  if (authority.kind === "unresolved") {
    return {
      kind: "unresolved",
      why: `the supervisor pin record would not read (${authority.why}), so the current chair is unknown`,
    };
  }
  const label = supervisorSessionLabel({ session: authority.record.session });
  if (authority.record.session.host !== "claude-code") {
    return {
      kind: "unresolved",
      why: `the recorded chair ${label} is a Codex thread, whose working directory is not read here`,
    };
  }
  if (registry.kind === "unread") {
    return {
      kind: "unresolved",
      why: `the Claude session registry could not be read (${registry.why}), so the recorded chair's doc is unknown`,
    };
  }
  const slugs = new Set(
    registry.sessions
      .filter((row) => isSupervisorSession({ disposition, session: { host: "claude-code", id: row.sessionId } }))
      .map((row) => basename(row.cwd)),
  );
  if (slugs.size === 1) {
    return { kind: "resolved", slug: [...slugs][0]! };
  }
  if (slugs.size > 1) {
    return {
      kind: "unresolved",
      why: `the Claude session registry names the recorded chair ${label} in ${String(slugs.size)} directories`,
    };
  }
  if (registry.refused.length > 0) {
    return {
      kind: "unresolved",
      why: `no readable registry file names the recorded chair ${label}, and ${String(registry.refused.length)} would not read`,
    };
  }
  return {
    kind: "unresolved",
    why: `the Claude session registry does not name the recorded chair ${label}, so its doc is unknown`,
  };
}

/**
 * When each handover slug's FIRST session was spawned — the instant a chair took its seat.
 *
 * @param sessions the folded session ledger, one item per spawn
 * @returns slug to earliest `spawnedIso`, omitting every session that names no slug or no instant
 */
export function firstSeatedInstants({ sessions }: { sessions: readonly SessionItem[] }): ReadonlyMap<string, string> {
  const seated = new Map<string, string>();
  for (const item of sessions) {
    const slug = item.slug;
    const spawnedIso = item.spawnedIso;
    if (slug === undefined || spawnedIso === undefined) {
      continue;
    }
    const earlier = seated.get(slug);
    if (earlier === undefined || spawnedIso < earlier) {
      seated.set(slug, spawnedIso);
    }
  }
  return seated;
}

/**
 * Decide which `role: supervisor` docs the recorded chair has superseded.
 *
 * A doc is superseded when it declares `role: supervisor`, is not the recorded chair's own doc, and was seated
 * STRICTLY before the recorded chair's doc was. A supervisor doc with no recorded seating has never been a chair —
 * that is the successor doc written ahead of a handoff, and it stays runnable.
 *
 * @param docs every live board doc, as slug and declared role
 * @param chair the recorded chair's slug, from {@link recordedChairSlug}, or why it could not be named
 * @param seatedIso each slug's first seating, from {@link firstSeatedInstants}
 * @returns the superseded slugs, or an empty set carrying why none could be judged
 */
export function supersededSupervisorDocs({
  docs,
  chair,
  seatedIso,
}: {
  docs: readonly SupervisorDocRow[];
  chair: RecordedChairSlug;
  seatedIso: ReadonlyMap<string, string>;
}): SupervisorSupersession {
  if (chair.kind === "unresolved") {
    return { superseded: new Set(), unresolved: chair.why };
  }
  const chairSlug = chair.slug;
  const chairSeatedIso = seatedIso.get(chairSlug);
  if (chairSeatedIso === undefined) {
    return {
      superseded: new Set(),
      unresolved: `the recorded chair's doc ${chairSlug} has no recorded seating, so nothing can be ordered against it`,
    };
  }
  const superseded = new Set(
    docs
      .filter((doc) => doc.role === "supervisor" && doc.slug !== chairSlug)
      .filter((doc) => {
        const seated = seatedIso.get(doc.slug);
        if (seated === undefined) {
          return false;
        }
        return seated < chairSeatedIso;
      })
      .map((doc) => doc.slug),
  );
  return { superseded, unresolved: undefined };
}
