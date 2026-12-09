/**
 * Decoding one target's stored resync outcome, and reading every target's for a report — the store-facing half of
 * `./outcome.ts`. The records live in the store's `recipe-resync-state` register, one row per target
 * (`./resyncStatePort.ts`), so two targets finishing at the same moment write different rows and neither can clobber
 * the other's record.
 *
 * A row that is there but is not a resync record — not JSON when it was imported, not this shape, or another
 * target's record — is a typed {@link ResyncStateCorruptError}, never a missing one: read as absent, it made a target
 * that had been working for months read as never having succeeded, and the next write erased the last success it
 * held.
 */
import { isRecord } from "../../lib/parsers.js";
import { err, ok, type Result } from "../../lib/result.js";
import { type ResyncError, ResyncErrors, type ResyncState, type ResyncStateReadError } from "./outcome.js";
import { parseResyncState } from "./outcomeParse.js";
import type { ResyncStatePort } from "./resyncStatePort.js";

/** The field a retired record that was not JSON imports under (`./resyncStateHomeImport.ts`); decoded as corrupt. */
export const UNPARSEABLE_IMPORT_FIELD = "unparseableImport";

/**
 * Where a stored row is said to live, in a refusal.
 *
 * @param recipeId the row's key
 * @returns the store address
 */
export function resyncStateSource({ recipeId }: { readonly recipeId: string }): string {
  return `the store's recipe-resync-state row ${recipeId}`;
}

/**
 * Decode one stored row as the resync record of the target it is keyed by.
 *
 * @param key the row's key — the target's recipe id
 * @param value the stored document
 * @returns the record, or why it cannot be trusted
 */
export function decodeStoredResyncState({
  key,
  value,
}: {
  readonly key: string;
  readonly value: unknown;
}): Result<ResyncState, ResyncError> {
  const corrupt = ({ detail }: { readonly detail: string }): Result<never, ResyncError> =>
    err(ResyncErrors.stateCorrupt({ detail, path: resyncStateSource({ recipeId: key }), recipeId: key }));
  if (isRecord(value) && typeof value[UNPARSEABLE_IMPORT_FIELD] === "string") {
    return corrupt({ detail: value[UNPARSEABLE_IMPORT_FIELD] });
  }
  const parsed = parseResyncState({ value });
  if (parsed.isErr()) {
    return corrupt({ detail: parsed.error.join("; ") });
  }
  // A well-formed record for ANOTHER target — copied or renamed into this one's file before the import — would carry
  // that target's last success and blocker onto this row, so it is as untrustworthy as one that is not JSON.
  const { lastAttempt } = parsed.value;
  const heldKeys = [parsed.value.recipeId, ...(lastAttempt === null ? [] : [lastAttempt.recipeId])];
  const foreign = heldKeys.find((held) => held !== key);
  if (foreign !== undefined) {
    return corrupt({ detail: `it records ${foreign}, not this target` });
  }
  return ok(parsed.value);
}

/** Every target's record, and every one that cannot be read — or the whole register, when it cannot. */
export interface ResyncStateReport {
  readonly states: ReadonlyMap<string, ResyncState>;
  readonly corrupt: readonly ResyncStateReadError[];
}

/**
 * Everything remembered about every target, for a REPORT that prints what it could read beside what it could not.
 *
 * A register that cannot be read at all (an outage, an import that would not read) is ONE entry in `corrupt` that
 * applies to every row — the report says so beside each target — never an empty map presented as "nothing recorded".
 *
 * @param resyncState the resync-state register
 * @param home the state home whose store is read
 * @returns one entry per trustworthy record, and every record, or the register, that cannot be read
 */
export async function readAllResyncState({
  resyncState,
  home,
}: {
  readonly resyncState: ResyncStatePort;
  readonly home: string;
}): Promise<ResyncStateReport> {
  const all = await resyncState.readAll({ home });
  if (all.isErr()) {
    return { corrupt: [all.error], states: new Map() };
  }
  return all.value;
}
