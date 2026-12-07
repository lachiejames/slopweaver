/**
 * Where one transcript or one Codex pass lands on an axis, or the reason it cannot be placed — the joins behind
 * `./attribution.ts`.
 *
 * - **worktree** — a transcript's recorded `cwd`, a pass's `repoRoot`, spelled exactly as recorded: two spellings of
 *   one checkout are two rows, never guessed into one. A description-review pass read a SNAPSHOT
 *   (`pr-description-reviews/preparations/<id>/repo`), so its directory is the one the Claude session that prepared
 *   the snapshot ran in, read off that session's own transcript; the shell names the preparer.
 * - **row** and Claude **plan** — the SEAT a transcript or pass ran under ({@link seatAt}). The ledger's own
 *   `sessionId` is the harness's workspace id, never a Claude transcript id, so it cannot join the two; directory and
 *   time can. A row is the seat's `slug`, never a segment parsed out of a worktree path.
 * - Codex **plan** — the registered destination whose store holds the pass's thread rollouts
 *   (`../codex/threadPlanLookup.ts`), because a pass routes to whichever Codex plan ranks first, whatever its seat.
 *
 * Pure.
 */
import { basename, dirname } from "node:path";

import type { CodexArtifactRecord } from "../codex/types.js";
import { cwdIsWithin } from "./cwdAttribution.js";
import type { SessionPlanChoice } from "./planChoice.js";
import type { SessionEvent } from "./session.js";
import type { TranscriptSpend } from "./spendFold.js";

/** The axes a report can be cut along. */
export const ATTRIBUTION_AXES = ["worktree", "row", "plan"] as const;

/** One axis. */
export type AttributionAxis = (typeof ATTRIBUTION_AXES)[number];

/** What one row is keyed by. A plan is keyed by its model host too: aliases are unique only within one. */
export type AttributionKey =
  | { readonly kind: "worktree"; readonly path: string }
  | { readonly kind: "row"; readonly slug: string }
  | { readonly kind: "plan"; readonly host: "claude" | "codex"; readonly alias: string }
  | { readonly kind: "unattributed" };

/** One seat the session ledger recorded spawning, reduced to what attribution joins on. */
export interface SpawnedSeat {
  readonly cwd: string;
  readonly tsIso: string;
  readonly slug: string | undefined;
  readonly planChoice: SessionPlanChoice | undefined;
}

/** The Claude session that prepared a description-review snapshot, or why none can be named. */
export type SnapshotPreparer = { readonly session: string } | { readonly unplaced: string };

/** Where one contribution lands: a key, or the reason it cannot be placed. */
export type Placement = { readonly key: AttributionKey } | { readonly unplaced: string };

/** What a pass is placed by besides itself: the seats, each thread's plan, each snapshot's preparer. */
export interface PassJoins {
  readonly spawns: readonly SpawnedSeat[];
  readonly threadPlans: ReadonlyMap<string, string>;
  readonly snapshotSessions: ReadonlyMap<string, SnapshotPreparer>;
  /** Each top-level transcript by the Claude session id its file is named for. */
  readonly sessionTranscripts: ReadonlyMap<string, TranscriptSpend>;
}

/**
 * How long after a seat's session opens its `spawned` row may still be written and count as the seat it opened under.
 *
 * `cmux spawn` records the row once the boot is confirmed, so the transcript's first line PRECEDES it. MEASURED on
 * a supervisor hand-off chair: transcript first `timestamp` 12:07:29.691Z, ledger `spawned.tsIso` 12:07:38.662Z, a 9s
 * lag. Two minutes covers a slow boot and is far below any reseat of the same worktree. Reproduce for one seat:
 * `grep '"<slug>"' $SLOPWEAVER_HOME/sessions/sessions.jsonl` against `grep -m1 -o '"timestamp":"[^"]*"' <its transcript>`.
 */
const SPAWN_RECORD_LAG_MS = 120_000;

/**
 * Every `spawned` event in the session ledger, reduced to the fields attribution joins on.
 *
 * @param events the parsed ledger
 * @returns the seats, in ledger order
 */
export function spawnedSeatsOf({ events }: { events: readonly SessionEvent[] }): readonly SpawnedSeat[] {
  return events.flatMap((event) =>
    event.kind === "spawned"
      ? [{ cwd: event.cwd, planChoice: event.planChoice, slug: event.slug, tsIso: event.tsIso }]
      : [],
  );
}

/**
 * The seat a directory was running under at an instant: of the spawns whose directory holds it, the most specific
 * directory, and of those the latest spawned no more than {@link SPAWN_RECORD_LAG_MS} after the instant. A worktree
 * reseated on another plan therefore credits each transcript to the spawn live when it opened.
 *
 * @param cwd the directory a transcript or pass recorded
 * @param atIso when it began, `null` when nothing recorded it
 * @param spawns every spawned seat
 * @returns the seat, or the reason none can be named
 */
export function seatAt({
  cwd,
  atIso,
  spawns,
}: {
  cwd: string;
  atIso: string | null;
  spawns: readonly SpawnedSeat[];
}): SpawnedSeat | { readonly unplaced: string } {
  if (cwd === "") {
    return { unplaced: "it recorded no working directory" };
  }
  const holding = spawns.filter((spawn) => cwdIsWithin({ ancestor: spawn.cwd, cwd }));
  if (holding.length === 0) {
    return { unplaced: "no seat was spawned in its directory" };
  }
  if (atIso === null) {
    return { unplaced: "it carries no timestamp to pick its seat by" };
  }
  const latestMs = Date.parse(atIso) + SPAWN_RECORD_LAG_MS;
  const deepest = Math.max(...holding.map((spawn) => spawn.cwd.length));
  const live = holding
    .filter((spawn) => spawn.cwd.length === deepest && Date.parse(spawn.tsIso) <= latestMs)
    .toSorted((left, right) => Date.parse(right.tsIso) - Date.parse(left.tsIso));
  const seat = live[0];
  if (seat === undefined) {
    return { unplaced: "every seat in its directory was spawned more than two minutes after it began" };
  }
  return seat;
}

/** The row a seat was spawned for. */
function rowOf({ seat }: { seat: SpawnedSeat | { readonly unplaced: string } }): Placement {
  if ("unplaced" in seat) {
    return seat;
  }
  if (seat.slug === undefined) {
    return { unplaced: "its seat was spawned for no board row" };
  }
  return { key: { kind: "row", slug: seat.slug } };
}

/** The Claude plan a seat's spawn recorded. */
function claudePlanOf({ seat }: { seat: SpawnedSeat | { readonly unplaced: string } }): Placement {
  if ("unplaced" in seat) {
    return seat;
  }
  const choice = seat.planChoice;
  if (choice === undefined) {
    return { unplaced: "its seat's spawn recorded no plan" };
  }
  if (choice.kind === "ambient") {
    return { unplaced: "its seat ran on no registered plan (ambient sign-in)" };
  }
  if (choice.vendor !== "claude") {
    return { unplaced: "its seat's recorded plan is not a Claude plan" };
  }
  return { key: { alias: choice.alias, host: "claude", kind: "plan" } };
}

/**
 * Where one transcript lands on an axis.
 *
 * @param axis what the row is keyed by
 * @param spawns every spawned seat
 * @returns its key, or why it has none
 */
export function placeTranscript({
  axis,
  transcript,
  spawns,
}: {
  axis: AttributionAxis;
  transcript: TranscriptSpend;
  spawns: readonly SpawnedSeat[];
}): Placement {
  if (axis === "worktree") {
    if (transcript.cwd === "") {
      return { unplaced: "it recorded no working directory" };
    }
    return { key: { kind: "worktree", path: transcript.cwd } };
  }
  const seat = seatAt({ atIso: transcript.openedIso, cwd: transcript.cwd, spawns });
  if (axis === "row") {
    return rowOf({ seat });
  }
  return claudePlanOf({ seat });
}

/** The Codex plan a pass ran on, from the destination holding each of its threads. */
function codexPlanOf({
  record,
  threadPlans,
}: {
  record: CodexArtifactRecord;
  threadPlans: ReadonlyMap<string, string>;
}): Placement {
  const threads = record.attempts.flatMap((attempt) => (attempt.threadId === null ? [] : [attempt.threadId]));
  if (threads.length === 0) {
    return { unplaced: "no attempt reached a thread" };
  }
  const aliases = threads.map((thread) => threadPlans.get(thread));
  if (aliases.includes(undefined)) {
    return { unplaced: "its thread's rollout is in no registered Codex store" };
  }
  const [only, ...rest] = [...new Set(aliases)];
  if (only === undefined || rest.length > 0) {
    return { unplaced: "its threads sit in more than one Codex store" };
  }
  return { key: { alias: only, host: "codex", kind: "plan" } };
}

/**
 * The Claude session id a transcript path names, `undefined` for a subagent's (`<session>/subagents/<agent>.jsonl`),
 * whose file is named for the agent.
 *
 * @param path the transcript's path
 * @returns the session id
 */
export function transcriptSessionId({ path }: { path: string }): string | undefined {
  if (!path.endsWith(".jsonl") || basename(dirname(path)) === "subagents") {
    return undefined;
  }
  return basename(path, ".jsonl");
}

/** The directory a pass's work belongs to: its `repoRoot`, or the directory of the session that prepared its snapshot. */
function passDirectory({
  record,
  joins,
}: {
  record: CodexArtifactRecord;
  joins: PassJoins;
}): { readonly cwd: string } | { readonly unplaced: string } {
  const preparer = joins.snapshotSessions.get(record.repoRoot);
  if (preparer === undefined) {
    return { cwd: record.repoRoot };
  }
  if ("unplaced" in preparer) {
    return preparer;
  }
  const transcript = joins.sessionTranscripts.get(preparer.session);
  if (transcript === undefined || transcript.cwd === "") {
    return { unplaced: "the Claude session that prepared its review snapshot has no transcript read for the window" };
  }
  return { cwd: transcript.cwd };
}

/**
 * Where one pass lands on an axis.
 *
 * @param axis what the row is keyed by
 * @param record the pass
 * @param joins the seats, thread plans and snapshot preparers it is placed by
 * @returns its key, or why it has none
 */
export function placePass({
  axis,
  record,
  joins,
}: {
  axis: AttributionAxis;
  record: CodexArtifactRecord;
  joins: PassJoins;
}): Placement {
  if (axis === "plan") {
    return codexPlanOf({ record, threadPlans: joins.threadPlans });
  }
  const directory = passDirectory({ joins, record });
  if ("unplaced" in directory) {
    return directory;
  }
  if (axis === "worktree") {
    return { key: { kind: "worktree", path: directory.cwd } };
  }
  return rowOf({ seat: seatAt({ atIso: passStartedIso({ record }), cwd: directory.cwd, spawns: joins.spawns }) });
}

/**
 * When a pass began: its earliest attempt's start. `createdAtIso` is written once the pass FINISHES, so judging the
 * seat by it would credit a seat spawned mid-pass. A record with no attempt has only its creation to go by.
 */
function passStartedIso({ record }: { record: CodexArtifactRecord }): string {
  const starts = record.attempts
    .map((attempt) => attempt.startedAtIso)
    .toSorted((left, right) => Date.parse(left) - Date.parse(right));
  const first = starts[0];
  if (first === undefined) {
    return record.createdAtIso;
  }
  return first;
}

/**
 * The text a key is grouped and printed by.
 *
 * @param key the row's key
 * @returns its label
 */
export function attributionLabel({ key }: { key: AttributionKey }): string {
  if (key.kind === "worktree") {
    return key.path;
  }
  if (key.kind === "row") {
    return key.slug;
  }
  if (key.kind === "plan") {
    return `${key.host} ${key.alias}`;
  }
  return "unattributed";
}
