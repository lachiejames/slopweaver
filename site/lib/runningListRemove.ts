/**
 * Removing from the running list, as the console's route does it (`app/api/talk/list/route.ts`'s DELETE): the body
 * read into one number, which item a removal may take, the argv `talk list-remove` runs with, and the verb's receipt
 * and the route's answer decoded strictly. Only a voice or fleet item is ever removed; the owner's own are refused
 * here before any child runs and again by the verb under the list's lock. The rest of the wire is `./runningList.ts`'s.
 * Pure.
 */
import {
  isRecord,
  isSeq,
  OWNER_ORIGIN,
  onlyKeys,
  type RunningListItem,
  type RunningListSnapshot,
  runningListItemOf,
} from "./runningList";

/**
 * The DELETE body read into the number to remove, or the sentence it is refused with.
 *
 * @param body the parsed JSON body, `{ seq }`
 * @returns the number, or why not
 */
export function runningListRemoveOf({
  body,
}: {
  body: unknown;
}): { readonly kind: "remove"; readonly seq: number } | { readonly kind: "refused"; readonly why: string } {
  if (!isRecord(body) || !onlyKeys({ keys: ["seq"], record: body }) || !isSeq(body["seq"])) {
    return { kind: "refused", why: "the body must be { seq } naming one item's number" };
  }
  return { kind: "remove", seq: body["seq"] };
}

/**
 * Whether the list as just read lets a removal take a number: only a voice or fleet item it holds now. The verb
 * decides again under the list's lock; this is the route's own refusal, so an owner item is refused before any child
 * runs.
 *
 * @param snapshot the list read fresh for this removal
 * @returns `allowed`, `absent` for a number the list does not hold, or `protected` for the owner's own item
 */
export function runningListRemovable({
  seq,
  snapshot,
}: {
  seq: number;
  snapshot: Pick<RunningListSnapshot, "items">;
}): "allowed" | "absent" | "protected" {
  const held = snapshot.items.find((item) => item.seq === seq);
  if (held === undefined) {
    return "absent";
  }
  return held.origin === OWNER_ORIGIN ? "protected" : "allowed";
}

/**
 * The argv one removal from the console runs `talk list-remove` with. No argument says who removed it: the verb reads
 * the console's child marker `spawnVerb` sets (`./launcherQuiet.ts`), which the journal row records as the console.
 *
 * @returns the argv after `slopweaver`
 */
export function runningListRemoveArgv({ seq }: { seq: number }): readonly string[] {
  return ["talk", "list-remove", "--seq", String(seq), "--json"];
}

/**
 * The item `talk list-remove --json` printed it removed, or `undefined` for anything else: the whole receipt read, a
 * voice or fleet item, the remover the console's child observed itself to be.
 *
 * @param value the parsed stdout, `{ removal: { item, removedAtIso, removedBy }, journalPath }`
 * @returns the removed item
 */
export function runningListRemovalReceiptOf({ value }: { value: unknown }): RunningListItem | undefined {
  if (!isRecord(value) || !onlyKeys({ keys: ["journalPath", "removal"], record: value })) {
    return undefined;
  }
  const { journalPath, removal } = value;
  if (typeof journalPath !== "string" || journalPath === "" || !isRecord(removal)) {
    return undefined;
  }
  if (!onlyKeys({ keys: ["item", "removedAtIso", "removedBy"], record: removal })) {
    return undefined;
  }
  const { removedAtIso, removedBy } = removal;
  const item = runningListItemOf({ value: removal["item"] });
  if (item === undefined || item.origin === OWNER_ORIGIN) {
    return undefined;
  }
  if (typeof removedAtIso !== "string" || Number.isNaN(Date.parse(removedAtIso))) {
    return undefined;
  }
  const byConsole = isRecord(removedBy) && removedBy["kind"] === "console" && Object.keys(removedBy).length === 1;
  return byConsole ? item : undefined;
}

/**
 * What the console's route answers a removal. As with an add, a verb killed on its timeout may have written its row,
 * so the third arm sends the tray to read the list again rather than calling the removal failed.
 */
export type RunningListRemoveResult =
  | { readonly outcome: "removed"; readonly item: RunningListItem }
  | { readonly outcome: "refused"; readonly why: string }
  | { readonly outcome: "unknown"; readonly why: string };

/**
 * The route's answer to a removal, or `undefined` for anything it never sends.
 *
 * @param value the parsed response body
 * @returns the answer
 */
export function runningListRemoveResultOf({ value }: { value: unknown }): RunningListRemoveResult | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { outcome, item, why } = value;
  const failed = outcome === "refused" || outcome === "unknown";
  if (failed && typeof why === "string" && onlyKeys({ keys: ["outcome", "why"], record: value })) {
    return { outcome, why };
  }
  const read = runningListItemOf({ value: item });
  if (outcome !== "removed" || read === undefined || !onlyKeys({ keys: ["item", "outcome"], record: value })) {
    return undefined;
  }
  return { item: read, outcome };
}
