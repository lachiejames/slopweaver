/**
 * Where an `events tail` run starts reading the supervisor stream — split from `tail.ts` so the cursor rules
 * sit in one place: an explicit `--since <seq>` wins, else the named cursor, else the whole stream, and a cursor
 * NAME is checked either way.
 */
import { usableCursorName } from "../../../events/cursor.js";
import type { SupervisorEventStoreError } from "../../../events/errors.js";
import type { SupervisorEventPort } from "../../../events/store.js";
import { err, ok, type Result } from "../../../lib/result.js";
import type { EventsTailRequest } from "./tail.js";

/** Where a run starts, and the revision of the named cursor it will write back to, when one is recorded. */
export interface TailStart {
  /** The last seq already consumed: the run prints from the line after it. */
  readonly afterSeq: number;
  /** The named cursor's revision, the write-back pins to it; undefined when no cursor is named or recorded. */
  readonly cursorRevision: number | undefined;
}

/**
 * Where this run starts reading: an explicit `--since`, else the named cursor, else the whole stream.
 *
 * The NAME is checked even when `--since` skips the position: this run still writes the cursor back under that name.
 * `--since` also bypasses a cursor row that will not decode, exactly as it bypassed an untrusted cursor file.
 *
 * @param events the supervisor stream
 * @param request the already-resolved request
 * @returns the position and cursor revision, or the refusal when the cursor name or row is unusable
 */
export async function resolveTailStart({
  events,
  request,
}: {
  events: SupervisorEventPort;
  request: Pick<EventsTailRequest, "cursorName" | "home" | "since">;
}): Promise<Result<TailStart, SupervisorEventStoreError>> {
  const named = request.cursorName;
  if (named === undefined) {
    if (request.since !== undefined) {
      return ok({ afterSeq: request.since, cursorRevision: undefined });
    }
    return ok({ afterSeq: 0, cursorRevision: undefined });
  }
  const usable = usableCursorName({ name: named });
  if (usable.isErr()) {
    return err(usable.error);
  }
  const cursor = await events.readCursor({ home: request.home, name: named });
  if (cursor.isErr()) {
    if (request.since !== undefined && cursor.error.code === "SUPERVISOR_CURSOR_INVALID") {
      return ok({ afterSeq: request.since, cursorRevision: undefined });
    }
    return err(cursor.error);
  }
  if (request.since !== undefined) {
    return ok({ afterSeq: request.since, cursorRevision: cursor.value?.revision });
  }
  if (cursor.value === undefined) {
    return ok({ afterSeq: 0, cursorRevision: undefined });
  }
  return ok({ afterSeq: cursor.value.afterSeq, cursorRevision: cursor.value.revision });
}
