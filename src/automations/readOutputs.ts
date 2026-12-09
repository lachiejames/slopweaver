/**
 * The effectful half of `./outputs.ts` and `./steering.ts`: each store read ONCE per status read, then indexed by
 * recipe, so the cost of a read grows with the stores and never with the number of cards. The relay ledger's steers
 * are `./readSteers.ts`'s.
 *
 * Bounded on purpose: the board is never listed — a finding is opened by
 * the one slug its failure derives. An unreadable store is an issue, never an empty reading.
 */
import type { HandRegisterPort } from "../hand/registerPort.js";
import { readHandRegister } from "../hand/store.js";
import { settledAskOf } from "../handover/askRow.js";
import { readExactDoc } from "../handover/store.js";
import { unsetFieldAsNull } from "../lib/absent.js";
import type { RecipeDefinition } from "../live/automation/definition.js";
import type { RecipeDefinitionRowDates } from "../live/automation/definitionStore.js";
import { failureFindingSlug } from "../live/automation/failureHold.js";
import type { FiringPostingPort } from "../live/automation/postingPort.js";
import type { RecipeSlotAttempt } from "../live/automation/slotAttempt.js";
import { slotAttemptKey } from "../live/automation/slotKey.js";
import { readReadingIndex } from "../readings/store.js";
import { stateHomePaths } from "../stateHome.js";
import { type FiringView, firingViewsOf } from "./card.js";
import { RECENT_FIRINGS } from "./cardAnswers.js";
import {
  type AutomationOutputs,
  automationOutputs,
  type FindingLookup,
  type NoteOutput,
  type PostingLookup,
  type ReadingOutput,
  recipeActor,
} from "./outputs.js";
import { whatOf } from "./rowAsks.js";
import { type AutomationSteering, automationSteering, type EarliestTrace, type SteerView } from "./steering.js";

/**
 * The gap a store reports when some of its lines would not read, said as an issue too — `null` when every line read,
 * so a partly unreadable store never draws as complete.
 *
 * @param issues where the gap is said
 * @param undecoded how many lines would not read
 * @param what the store's line, in the gap's words
 * @returns the gap, or `null` when every line read
 */
export function undecodedGap({
  issues,
  undecoded,
  what,
}: {
  issues: string[];
  undecoded: number;
  what: string;
}): string | null {
  if (undecoded === 0) {
    return null;
  }
  const gap = `${String(undecoded)} ${what} line(s) would not read — a card may be missing what they held`;
  issues.push(gap);
  return gap;
}

/**
 * Readings grouped by who took them, or none with the reason said.
 *
 * @param home the state home
 * @param issues where an unreadable index is said
 * @returns readings by their `by` value, and why the index would not read when it would not
 */
export function readingsByActor({ home, issues }: { home: string; issues: string[] }): {
  rows: ReadonlyMap<string, readonly ReadingOutput[]>;
  gap: string | null;
} {
  const index = readReadingIndex({ home });
  const byActor = new Map<string, ReadingOutput[]>();
  if (index.isErr()) {
    const gap = `${index.error.message} — no card shows the readings its row took`;
    issues.push(gap);
    return { gap, rows: byActor };
  }
  for (const record of index.value) {
    const reading = { atIso: record.recordedAtIso, bytes: record.bytes, file: record.file, producer: record.producer };
    const list = byActor.get(record.by);
    if (list === undefined) {
      byActor.set(record.by, [reading]);
    } else {
      list.push(reading);
    }
  }
  return { gap: null, rows: byActor };
}

/**
 * Floating notes grouped by who posted them, or none with the reason said.
 *
 * @param home the state home
 * @param issues where an unreadable register is said
 * @param register the hand register's door
 * @returns notes by their `postedBy` value, and why the register would not read when it would not
 */
export async function notesByActor({
  home,
  issues,
  register,
}: {
  home: string;
  issues: string[];
  register: HandRegisterPort;
}): Promise<{
  rows: ReadonlyMap<string, readonly NoteOutput[]>;
  gap: string | null;
}> {
  const read = await readHandRegister({ home, register });
  const byActor = new Map<string, NoteOutput[]>();
  if (read.isErr()) {
    const gap = `${read.error.message} — no card shows the floating notes its row put up`;
    issues.push(gap);
    return { gap, rows: byActor };
  }
  for (const row of read.value.rows) {
    if (row.kind !== "posted") {
      continue;
    }
    const { step } = row;
    const note = { atIso: step.postedIso, url: unsetFieldAsNull({ key: "url", record: step }), what: step.what };
    const list = byActor.get(step.postedBy);
    if (list === undefined) {
      byActor.set(step.postedBy, [note]);
    } else {
      list.push(note);
    }
  }
  return { gap: undecodedGap({ issues, undecoded: read.value.unparsed.length, what: "floating-note" }), rows: byActor };
}

/** Every firing's posting, read ONCE per status read and keyed by the firing's slot key, and why it would not read. */
export interface PostingIndex {
  readonly byKey: ReadonlyMap<string, PostingLookup>;
  /** Why the register would not read at all, so every firing's posting is unknown; `null` when it read. */
  readonly gap: string | null;
}

/**
 * Read every posting once — one paged scan of the store's posting register — so no card reads it per firing.
 *
 * @param postings the posting register's port
 * @param home the state home
 * @param issues where an unreadable register is said
 * @returns the index, and the gap every firing's posting then carries
 */
export async function postingsByFiring({
  postings,
  home,
  issues,
}: {
  postings: FiringPostingPort;
  home: string;
  issues: string[];
}): Promise<PostingIndex> {
  const scanned = await postings.scan({ home });
  if (scanned.isErr()) {
    issues.push(scanned.error.message);
    return { byKey: new Map(), gap: scanned.error.message };
  }
  const byKey = new Map<string, PostingLookup>();
  for (const { key, posting } of scanned.value) {
    byKey.set(
      key,
      posting.isOk() ? { kind: "found", posting: posting.value } : { kind: "unreadable", why: posting.error.message },
    );
  }
  return { byKey, gap: null };
}

/**
 * What the posting register holds for one firing.
 *
 * @param postings every posting, read once
 * @param recipeId the row
 * @param slotIso the firing
 * @returns the lookup
 */
function postingLookup({
  postings,
  recipeId,
  slotIso,
}: {
  postings: PostingIndex;
  recipeId: string;
  slotIso: string;
}): PostingLookup {
  const found = postings.byKey.get(slotAttemptKey({ recipeId, slotIso }));
  if (found !== undefined) {
    return found;
  }
  if (postings.gap !== null) {
    return { kind: "unreadable", why: postings.gap };
  }
  return { kind: "none" };
}

/**
 * The finding a failed or dead firing filed, read by the slug its failure derives — `none` for any other firing.
 *
 * @param home the state home
 * @param recipeId the row
 * @returns the lookup
 */
function findingLookup({
  home,
  recipeId,
  firing,
}: {
  home: string;
  recipeId: string;
  firing: FiringView;
}): FindingLookup {
  if (firing.outcome !== "failed" && firing.outcome !== "dead") {
    return { kind: "none" };
  }
  const slug = failureFindingSlug({ attempt: firing.attempt, recipeId, slotIso: firing.slotIso });
  const read = readExactDoc({ handoverDir: stateHomePaths({ home }).handovers, slug });
  if (read.isErr()) {
    return { kind: "unreadable", why: read.error.message };
  }
  if (read.value === undefined) {
    return { kind: "none" };
  }
  const { doc } = read.value;
  const settled = settledAskOf({ doc });
  let summary: string | null = null;
  if (doc.summary !== undefined) {
    summary = doc.summary;
  } else if (doc.problem !== undefined) {
    summary = doc.problem;
  }
  return {
    finding: { settlement: settled === undefined ? null : settled.settlement, slug, status: doc.status, summary },
    kind: "found",
  };
}

/** The older of the row's creation and its oldest firing, named as which, or `null` when neither is known. */
function earliestTraceOf({
  bornIso,
  oldest,
}: {
  bornIso: string | null;
  oldest: FiringView | undefined;
}): { atIso: string; from: EarliestTrace } | null {
  const traces: { atIso: string; from: EarliestTrace }[] = [];
  if (bornIso !== null) {
    traces.push({ atIso: bornIso, from: "file-born" });
  }
  if (oldest !== undefined) {
    traces.push({ atIso: oldest.startedAtIso, from: "oldest-firing" });
  }
  const earliest = traces.toSorted((a, b) => a.atIso.localeCompare(b.atIso))[0];
  if (earliest === undefined) {
    return null;
  }
  return earliest;
}

/** The rows one actor left in a store read once for every card, or none. */
function rowsOf<T>({ store, key }: { store: { rows: ReadonlyMap<string, readonly T[]> }; key: string }): readonly T[] {
  const rows = store.rows.get(key);
  if (rows === undefined) {
    return [];
  }
  return rows;
}

/**
 * One row's outputs and steering, joined from the stores already read once for every card.
 *
 * @param dates when the row's definition was created and last written, read off its store row
 * @param firings every firing the slot ledger holds for the row
 * @param nextFiringIso when it next fires, or `null`
 * @param readings readings by actor, and why the index would not read
 * @param notes floating notes by actor, and why the register would not read
 * @param steers steers by recipe, and why the relay ledger would not read
 * @returns the card's outputs and steering sections
 */
export function outputsAndSteering({
  definition,
  dates,
  firings,
  home,
  nextFiringIso,
  readings,
  notes,
  postings,
  steers,
}: {
  definition: RecipeDefinition;
  dates: RecipeDefinitionRowDates;
  firings: readonly RecipeSlotAttempt[];
  home: string;
  nextFiringIso: string | null;
  postings: PostingIndex;
  readings: { rows: ReadonlyMap<string, readonly ReadingOutput[]>; gap: string | null };
  notes: { rows: ReadonlyMap<string, readonly NoteOutput[]>; gap: string | null };
  steers: { rows: ReadonlyMap<string, readonly SteerView[]>; gap: string | null };
}): { outputs: AutomationOutputs; steering: AutomationSteering } {
  const { recipeId } = definition;
  const views = firingViewsOf({ attempts: firings });
  const actor = recipeActor({ recipeId });
  const postingFor = ({ slotIso }: { slotIso: string }): PostingLookup =>
    postingLookup({ postings, recipeId, slotIso });
  const outputGaps = [readings.gap, notes.gap].filter((gap): gap is string => gap !== null);
  const outputs = automationOutputs({
    findingFor: ({ firing }) => findingLookup({ firing, home, recipeId }),
    firings: views.slice(0, RECENT_FIRINGS),
    kind: definition.kind,
    notes: rowsOf({ key: actor, store: notes }),
    postingFor,
    readings: rowsOf({ key: actor, store: readings }),
    storeGap: outputGaps.length === 0 ? null : outputGaps.join("; "),
  });
  const steering = automationSteering({
    earliest: earliestTraceOf({ bornIso: dates.createdAt.toISOString(), oldest: views.at(-1) }),
    editedIso: dates.updatedAt.toISOString(),
    firings: views,
    nextFiringIso,
    postingFor,
    recipeId,
    steers: rowsOf({ key: recipeId, store: steers }),
    storeGap: steers.gap,
    what: whatOf({ definition }),
  });
  return { outputs, steering };
}
