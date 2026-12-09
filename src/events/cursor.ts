/**
 * Named `seq` cursors over the supervisor stream — what makes a reader RESUME rather than replay. Each is one row of
 * the `supervisor-event-cursors` keyed register, keyed by its name.
 *
 * One row per name, so the supervisor's sweep and (say) an ad-hoc drain never fight over one position. The name is
 * validated rather than sanitised: a caller that passes `../../etc/thing` gets a refusal naming the rule, not a cursor
 * filed somewhere surprising. Silently rewriting a caller's key is how two different names quietly become one cursor.
 */
import { err, ok, type Result } from "#lib/result.js";

import { type SupervisorEventStoreError, SupervisorEventStoreErrors } from "./errors.js";

/** What a cursor name may be: lowercase, digits and hyphens, starting with an alphanumeric, at most 64. */
const CURSOR_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** One recorded position: the last `seq` a reader consumed, and when it said so. */
export interface SupervisorEventCursorDocument {
  readonly afterSeq: number;
  /** When it was recorded, for a human; absent on a cursor imported from a file that carried only its offset. */
  readonly recordedAtIso?: string;
}

/**
 * Check a cursor name.
 *
 * @param name the name a caller passed
 * @returns the name, or the refusal naming the rule
 */
export function usableCursorName({ name }: { name: string }): Result<string, SupervisorEventStoreError> {
  return CURSOR_NAME.test(name) ? ok(name) : err(SupervisorEventStoreErrors.nameUnusable({ name }));
}

/**
 * Decode one stored cursor row.
 *
 * A row that is there and will not decode is refused rather than read as no cursor: a silent rewind to the start
 * re-delivers the whole stream as new, and a reader cannot tell that replay from a real burst.
 *
 * @param key the cursor's name
 * @param value the stored document
 * @returns the cursor, or the refusal naming what is wrong with it
 */
export function decodeSupervisorEventCursor({
  key,
  value,
}: {
  key: string;
  value: unknown;
}): Result<SupervisorEventCursorDocument, SupervisorEventStoreError> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return err(SupervisorEventStoreErrors.cursorInvalid({ detail: "the stored cursor is not an object", name: key }));
  }
  const afterSeq: unknown = Reflect.get(value, "afterSeq");
  if (typeof afterSeq !== "number" || !Number.isSafeInteger(afterSeq) || afterSeq < 0) {
    return err(
      SupervisorEventStoreErrors.cursorInvalid({ detail: "afterSeq is not a non-negative whole number", name: key }),
    );
  }
  const recordedAtIso: unknown = Reflect.get(value, "recordedAtIso");
  if (recordedAtIso === undefined) {
    return ok({ afterSeq });
  }
  if (typeof recordedAtIso !== "string") {
    return err(SupervisorEventStoreErrors.cursorInvalid({ detail: "recordedAtIso is not a string", name: key }));
  }
  return ok({ afterSeq, recordedAtIso });
}
