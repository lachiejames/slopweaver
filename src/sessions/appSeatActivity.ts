/**
 * What each joined app seat's picture adds to its `session watch` row. Pure: the rows `./appWatchRows.ts` joined, each
 * seat's picture facts and the instant the report is judged at in, rows and diagnostics out.
 *
 * The app's `state` alone undercounts: `running` is set only by a turn the app itself submitted
 * (`desktop/src/sessionEcho.ts`), so a seat woken by a peer message or a task notification runs its tool calls while
 * reading `idle`. Each joined seat's read-only picture therefore adds three facts — a call in flight, the last call's
 * instant, the call count — and nothing else a picture holds (a call's name, kind, arguments or ids) is carried past
 * {@link appSeatActivityOf}. An idle seat with a call in flight, or a last call within the idle window, reads
 * `working`; a picture that cannot be read keeps the app's state and says so in words built from codes alone
 * (`harnessFailureWords`), since the app's own message is the app's to word and could name a call.
 */
import { parseStrictIsoInstantMs } from "#lib/date.js";
import type { Result } from "#lib/result.js";
import { harnessFailureWords, type SessionHarnessError } from "../sessionHarness/errors.js";
import type { AppSessionPicture } from "../sessionHarness/pictureWire.js";
import type { AppSessionWatchReport } from "./appWatchRows.js";
import { compareSessionWatchRows, type SessionWatchRow } from "./watchReport.js";

/**
 * What one joined seat's picture came to: the three facts the report keeps — whether any call is in flight, when the
 * app last heard of a call, and how many calls it has seen — or why it could not be read.
 */
export type AppSeatActivity =
  | {
      readonly kind: "read";
      readonly inFlight: boolean;
      readonly lastActivityAtIso: string | undefined;
      readonly toolCalls: number;
    }
  | { readonly kind: "unread"; readonly why: string };

/**
 * One seat's activity from its picture read: the three facts when it was read, else why not, in codes alone.
 *
 * @param handle the `app:` handle the picture was asked for
 * @param read what the picture read came to
 * @returns the seat's activity
 */
export function appSeatActivityFromRead({
  handle,
  read,
}: {
  handle: string;
  read: Result<AppSessionPicture, SessionHarnessError>;
}): AppSeatActivity {
  if (read.isErr()) {
    return { kind: "unread", why: harnessFailureWords({ error: read.error }) };
  }
  return appSeatActivityOf({ handle, picture: read.value });
}

/**
 * The three facts the report keeps out of one seat's picture, or why the picture is not that seat's.
 *
 * @param handle the `app:` handle the picture was asked for
 * @param picture what the app answered
 * @returns whether a call is in flight, the last activity instant and the call count — or why none is
 */
export function appSeatActivityOf({
  handle,
  picture,
}: {
  handle: string;
  picture: AppSessionPicture;
}): AppSeatActivity {
  if (picture.session.handle !== handle) {
    return { kind: "unread", why: `the desktop app answered with the picture of another session` };
  }
  const { countsByKind, inFlight, lastActivityAtIso } = picture.facts;
  return {
    inFlight: inFlight.length > 0,
    kind: "read",
    lastActivityAtIso,
    toolCalls: Object.values(countsByKind).reduce((sum, count) => sum + count, 0),
  };
}

/**
 * One seat's row with what its picture says: the call count and quiet time read, and `working` when the app's state
 * says idle but a call is in flight or the last one came within the idle window.
 *
 * @returns the row, and the sentence for anything in the picture it could not use
 */
function activeRow({
  row,
  activity,
  nowMs,
  idleAfterMs,
}: {
  row: SessionWatchRow;
  activity: AppSeatActivity | undefined;
  nowMs: number;
  idleAfterMs: number;
}): { readonly row: SessionWatchRow; readonly diagnostics: readonly string[] } {
  const handle = row.workspaceId;
  if (row.signal === "app-ended") {
    // An ended seat has no picture to read: the app that hosted it quit, so its row stands on the quit record.
    return { diagnostics: [], row };
  }
  if (activity === undefined || activity.kind === "unread") {
    const why = activity === undefined ? "it was not asked for" : activity.why;
    return {
      diagnostics: [
        `the desktop app's picture of ${handle} could not be read (${why}), so its signal is the app's state alone and its tool calls and quiet time are not read`,
      ],
      row,
    };
  }
  const lastMs =
    activity.lastActivityAtIso === undefined
      ? undefined
      : parseStrictIsoInstantMs({ text: activity.lastActivityAtIso });
  const counted: SessionWatchRow = { ...row, toolCalls: activity.toolCalls, toolCallsMeasured: true };
  const diagnostics =
    activity.lastActivityAtIso !== undefined && lastMs === undefined
      ? [`the desktop app gave ${handle} a last-activity instant that names no instant, so its quiet time is not read`]
      : [];
  const quietMs = lastMs === undefined ? undefined : Math.max(0, nowMs - lastMs);
  const timed: SessionWatchRow =
    lastMs === undefined || quietMs === undefined
      ? counted
      : {
          ...counted,
          activityMeasured: true,
          lastActivityAtIso: new Date(lastMs).toISOString(),
          quietMinutes: Math.floor(quietMs / 60_000),
        };
  return { diagnostics, row: promotedRow({ activity, idleAfterMs, quietMs, row: timed }) };
}

/**
 * A row the app's state reads idle, read `working` when a call is in flight or the last came within the idle window.
 *
 * @returns the row, its signal and event name moved when the picture says a turn is running
 */
function promotedRow({
  row,
  activity,
  quietMs,
  idleAfterMs,
}: {
  row: SessionWatchRow;
  activity: { readonly inFlight: boolean };
  quietMs: number | undefined;
  idleAfterMs: number;
}): SessionWatchRow {
  if (row.signal !== "idle") {
    return row;
  }
  if (activity.inFlight) {
    return { ...row, lastEventName: `${row.lastEventName}, a tool call in flight`, signal: "working" };
  }
  if (quietMs !== undefined && quietMs < idleAfterMs) {
    return { ...row, lastEventName: `${row.lastEventName}, a tool call within the idle window`, signal: "working" };
  }
  return row;
}

/**
 * Every joined app seat's row with what its picture says, re-sorted, since a seat read `working` moves in the order.
 *
 * @param rows the joined app seats' rows, as `appSessionWatchRows` drew them
 * @param activity each seat's picture facts by its `app:` handle
 * @param nowMs the instant the report is judged at, which quiet time is measured to
 * @param idleAfterMs how long a seat's last call may be past and the seat still read `working`
 * @returns the rows, and a sentence for each picture that could not be used
 */
export function withAppSeatActivity({
  rows,
  activity,
  nowMs,
  idleAfterMs,
}: {
  rows: readonly SessionWatchRow[];
  activity: ReadonlyMap<string, AppSeatActivity>;
  nowMs: number;
  idleAfterMs: number;
}): AppSessionWatchReport {
  const active = rows.map((row) => activeRow({ activity: activity.get(row.workspaceId), idleAfterMs, nowMs, row }));
  return {
    diagnostics: active.flatMap((seat) => seat.diagnostics),
    rows: active.map((seat) => seat.row).toSorted((left, right) => compareSessionWatchRows({ left, right })),
  };
}
