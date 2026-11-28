/**
 * The running list's removals journal, `$home/talk/running-list-removals.jsonl` (`0600`), and the pure half of it: what
 * a removal may take, what one removal row is, the one line `talk list-remove` writes for it, and what the rows do to
 * the list a read answers.
 * `./runningListStore.ts` reads and appends it under the list's own lock.
 *
 * ## The row IS the removal
 *
 * A removal never rewrites `running-list.json`. It appends one durable row naming the whole item it took, and every
 * read of the list drops an item that row names; the next add rewrites the file without it. So there is no moment where
 * the list has lost an item the journal does not record, or the journal records one the list still shows: the row
 * landing is the item going.
 *
 * ## A row matches the WHOLE item, never its number alone
 *
 * A list file lost and recreated holds items the journal has never seen, so a row naming `#3` alone could hide an
 * unrelated item stored under that number. A row applies only to an item equal to the one it recorded, field for field;
 * one that matches nothing stored is history, read and passed over. A read also numbers on past every row, so a
 * recreated list never gives a removed number again.
 *
 * ## Strict, and refused whole
 *
 * A line that is not byte for byte the one the verb writes for its row, an owner item in a row, a blank interior line
 * or a tail with no newline is damage, and every read of the list refuses it: skipping a line would put back on the
 * list an item the owner took off. Two rows naming the same item are not damage: applying a removal twice removes
 * nothing more. A last line with no newline is a removal cut off mid-write, which never took; the refusal names the
 * file and that repair, deleting the unfinished line.
 *
 * ## A removed request is never added again
 *
 * An add retried with the request id of an item a row names is refused as removed and writes nothing, so a writer
 * retrying after the item was taken off never puts it back under a new number.
 *
 * ## Residue: the journal only grows
 *
 * Every read parses the whole journal, and nothing shrinks it: a row is the record of a removal and the reason a retried
 * add stays refused, so dropping one would forget both. It grows by one line per removal a person or a session asks for,
 * about three hundred bytes each.
 *
 * Pure: no I/O.
 */
import { z } from "zod";

import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse, safeJsonStringify } from "#lib/safeJson.js";

import { CONSOLE_CHILD_ENV } from "../builtCli/consoleRebuildWait.js";
import { grantSessionId } from "../hatch/grantSession.js";
import {
  OWNER_ORIGIN,
  type RunningListDocument,
  type RunningListItem,
  runningListDraftOf,
  runningListItemSchema,
  storedItemOf,
} from "./runningList.js";
import { type RunningListError, RunningListErrors } from "./runningListErrors.js";

/**
 * Who removed an item, as the process observed it: the console, a visible Claude Code or Codex session, or a terminal
 * with neither. Attributable, never authenticated, and never the owner by name, since no process can prove it is;
 * recorded for the journal, and nothing branches on it.
 */
export type RunningListRemover =
  { readonly kind: "console" } | { readonly kind: "session"; readonly session: string } | { readonly kind: "terminal" };

/** One removal, as the journal holds it. */
export interface RunningListRemoval {
  /** The item removed, whole, exactly as the list held it. */
  readonly item: RunningListItem;
  /** When it was removed, canonical ISO. */
  readonly removedAtIso: string;
  readonly removedBy: RunningListRemover;
}

/** A canonical ISO instant, as `toISOString` writes one. */
const canonicalIso = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value, {
    message: "removedAtIso is not a canonical ISO instant",
  });

/** One removal row's shape. */
const removalSchema = z.strictObject({
  item: runningListItemSchema,
  removedAtIso: canonicalIso,
  removedBy: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("console") }),
    z.strictObject({ kind: z.literal("session"), session: z.string().regex(/\S/u, "session is blank") }),
    z.strictObject({ kind: z.literal("terminal") }),
  ]),
});

/**
 * Who is removing, as the process observed it in its own environment: the marker the console sets on every child it
 * launches (`site/lib/launcherQuiet.ts`), else the visible session the environment names, else a terminal. No flag or
 * argument chooses it. It is attributable, never authenticated — whoever starts a process sets its environment — so it
 * is a record and never a permission: an owner item is refused for all three.
 *
 * @param env the environment the console marker and the session id are read from
 * @returns the remover the row records
 */
export function runningListRemoverOf({
  env,
}: {
  env: Readonly<Record<string, string | undefined>>;
}): RunningListRemover {
  if (env[CONSOLE_CHILD_ENV] === "1") {
    return { kind: "console" };
  }
  const session = grantSessionId({ env });
  if (session === undefined) {
    return { kind: "terminal" };
  }
  return { kind: "session", session };
}

/**
 * The number a removal names, read from its text: a whole number from 1 with no sign, padding or fraction, as `talk
 * list` prints it after `#`.
 *
 * @param text what was given, `undefined` when nothing was
 * @returns the number, or why it names no item
 */
export function runningListSeqOf({ text }: { text: string | undefined }): Result<number, RunningListError> {
  if (text === undefined) {
    return err(RunningListErrors.seqInvalid({ given: undefined }));
  }
  const seq = Number(text);
  if (!/^[1-9]\d*$/u.test(text) || !Number.isSafeInteger(seq)) {
    return err(RunningListErrors.seqInvalid({ given: text }));
  }
  return ok(seq);
}

/**
 * The item a removal by number takes: one the list holds now, put there by the voice or the fleet. The owner's own
 * item is refused, never taken, whoever asks.
 *
 * @param document the list as read under the lock, its removals already applied
 * @param seq the number the removal names
 * @returns the item to remove, or why none is
 */
export function removableRunningListItem({
  document,
  seq,
}: {
  document: RunningListDocument;
  seq: number;
}): Result<RunningListItem, RunningListError> {
  const held = document.items.find((item) => item.seq === seq);
  if (held === undefined) {
    return err(RunningListErrors.itemNotHeld({ seq }));
  }
  if (held.origin === OWNER_ORIGIN) {
    return err(RunningListErrors.ownerItemProtected({ seq }));
  }
  return ok(held);
}

/** The remover with its fields in one fixed order. */
function removerInOrder({ removedBy }: { removedBy: RunningListRemover }): RunningListRemover {
  if (removedBy.kind === "session") {
    return { kind: "session", session: removedBy.session };
  }
  return { kind: removedBy.kind };
}

/**
 * The one line `talk list-remove` writes for a row, every field in a fixed order. A read accepts a line only when it is
 * exactly this, so a row JSON would parse but the verb never wrote — a member given twice, reordered, re-spaced — is
 * damage rather than a row whose meaning `JSON.parse` picked.
 *
 * @returns the row's line, without its newline
 */
export function runningListRemovalLine({ removal }: { removal: RunningListRemoval }): string {
  return safeJsonStringify({
    label: "running list removal",
    value: {
      item: storedItemOf({ raw: removal.item }),
      removedAtIso: removal.removedAtIso,
      removedBy: removerInOrder({ removedBy: removal.removedBy }),
    },
  });
}

/**
 * Why a row would be refused by every read, or `undefined` when it would be read: the shape, an item the list would
 * hold, and never the owner's own. The writer asks this before appending, so it never writes a row its reader refuses.
 *
 * @returns the first refusal, or `undefined`
 */
export function runningListRemovalProblem({ removal }: { removal: RunningListRemoval }): string | undefined {
  const parsed = removalSchema.safeParse(removal);
  if (!parsed.success) {
    return parsed.error.issues[0]!.message;
  }
  if (parsed.data.item.origin === OWNER_ORIGIN) {
    return `item ${String(parsed.data.item.seq)} is the owner's own, which no removal takes`;
  }
  const draft = runningListDraftOf(storedItemOf({ raw: parsed.data.item }));
  if (draft.isErr()) {
    return `item ${String(parsed.data.item.seq)}: ${draft.error.message}`;
  }
  return undefined;
}

/**
 * Parse one journal line into a row.
 *
 * @param line the line's text, without its newline
 * @param lineNumber where the line sits, 1-based, for the refusal
 * @param path the journal the line came from, for the refusal
 * @returns the row, or the journal refused as damaged at that line
 */
export function runningListRemovalOf({
  line,
  lineNumber,
  path,
}: {
  line: string;
  lineNumber: number;
  path: string;
}): Result<RunningListRemoval, RunningListError> {
  const at = `line ${String(lineNumber)}`;
  let value: unknown;
  try {
    value = safeJsonParse({ label: "running list removal", text: line });
  } catch {
    return err(RunningListErrors.removalsUnreadable({ path, why: `${at} is not JSON` }));
  }
  const parsed = removalSchema.safeParse(value);
  if (!parsed.success) {
    return err(RunningListErrors.removalsUnreadable({ path, why: `${at}: ${parsed.error.issues[0]!.message}` }));
  }
  const removal: RunningListRemoval = {
    item: storedItemOf({ raw: parsed.data.item }),
    removedAtIso: parsed.data.removedAtIso,
    removedBy: parsed.data.removedBy,
  };
  const problem = runningListRemovalProblem({ removal });
  if (problem !== undefined) {
    return err(RunningListErrors.removalsUnreadable({ path, why: `${at}: ${problem}` }));
  }
  if (runningListRemovalLine({ removal }) !== line) {
    return err(
      RunningListErrors.removalsUnreadable({ path, why: `${at} is not the line talk list-remove writes for its row` }),
    );
  }
  return ok(removal);
}

/**
 * The removal a retried add's request id names: a row whose item carried that id. Any row counts, history included,
 * since a request id names one request and the item it put on the list was taken off.
 *
 * @param id the draft's request id
 * @param removals every row the journal holds
 * @returns the newest such row, or `undefined` when no removal names the id
 */
export function removalOfRequest({
  id,
  removals,
}: {
  id: string;
  removals: readonly RunningListRemoval[];
}): RunningListRemoval | undefined {
  return removals.findLast((removal) => removal.item.id === id);
}

/** One item as its canonical line, so two items compare equal exactly when every field does. */
function itemKey({ item }: { item: RunningListItem }): string {
  return safeJsonStringify({ label: "running list item", value: storedItemOf({ raw: item }) });
}

/**
 * The list a read answers: the stored list with every item a removal row names, whole, taken out. A row matching no
 * stored item is history and changes nothing. `nextSeq` is the stored one, raised past every number a row names, so a
 * removed number is never given again, even by a list file lost and recreated beside a journal that outlived it.
 *
 * @param document the list as stored
 * @param removals every row the journal holds
 * @returns the list without the removed items
 */
export function withoutRemovedItems({
  document,
  removals,
}: {
  document: RunningListDocument;
  removals: readonly RunningListRemoval[];
}): RunningListDocument {
  if (removals.length === 0) {
    return document;
  }
  const removed = new Set(removals.map((removal) => itemKey({ item: removal.item })));
  return {
    items: document.items.filter((item) => !removed.has(itemKey({ item }))),
    nextSeq: Math.max(document.nextSeq, ...removals.map((removal) => removal.item.seq + 1)),
    version: 1,
  };
}
