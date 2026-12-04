/**
 * `session watch`'s read of the seats the desktop app hosts: the session ledger off disk and the app's own `list`
 * over its socket, handed to the pure join (`../../../sessions/appWatchRows.ts`). The effectful edge only — every
 * decision about which seat is drawn, and every sentence about one that is not, is the pure module's.
 */

import { readAppSessionPicture, readAppSessions, WATCH_LIST_TIMEOUT_MS } from "../../../sessionHarness/appHarness.js";
import type { AppTransport } from "../../../sessionHarness/appSocketTransport.js";
import { harnessFailureWords } from "../../../sessionHarness/errors.js";
import {
  type AppSeatActivity,
  appSeatActivityFromRead,
  withAppSeatActivity,
} from "../../../sessions/appSeatActivity.js";
import { type AppSeatsRead, type AppSessionWatchReport, appSessionWatchRows } from "../../../sessions/appWatchRows.js";
import { foldSessions, parseSessionLog } from "../../../sessions/session.js";
import { readSessionLogTextChecked } from "../../../sessions/sessionStore.js";
import type { SupervisorPinRecord } from "../../../sessions/supervisorPin.js";
import type { SessionWatchRow } from "../../../sessions/watchReport.js";

/** Why no picture was asked for when the list spent the whole wait on the app. */
const NO_WAIT_LEFT = "the app's list used the whole wait, so no picture was asked for";

/**
 * Each joined seat's picture facts, read now, one read-only `picture.read` per seat, all at once and each given only
 * what the list left of the one wait — never one for a session the ledger holds no open row for, since only a joined
 * seat has a row here.
 *
 * @param remainingMs what is left of the one wait on the app; none left asks for no picture at all
 * @returns each seat's facts by its `app:` handle
 */
async function seatActivity({
  rows,
  transport,
  remainingMs,
}: {
  rows: readonly SessionWatchRow[];
  transport: AppTransport;
  remainingMs: number;
}): Promise<ReadonlyMap<string, AppSeatActivity>> {
  if (remainingMs <= 0) {
    return new Map(rows.map((row) => [row.workspaceId, { kind: "unread", why: NO_WAIT_LEFT }]));
  }
  const read = await Promise.all(
    rows.map(async (row): Promise<readonly [string, AppSeatActivity]> => {
      const handle = row.workspaceId;
      const picture = await readAppSessionPicture({ handle, timeoutMs: remainingMs, transport });
      return [handle, appSeatActivityFromRead({ handle, read: picture })];
    }),
  );
  return new Map(read);
}

/**
 * The app seats' rows and diagnostics, read now. A ledger that does not read gives no app rows and says so, since
 * membership is the ledger's; one holding a line that does not parse is folded from the lines that do, with a
 * diagnostic naming the lines, so one old corrupt line never hides every app seat and never hides silently.
 *
 * @param home the state home whose session ledger names the fleet's app seats
 * @param pin the supervisor pin record the report already read, `undefined` when none is recorded or it did not read
 * @param transport the request channel to the desktop app
 * @param nowMs the instant the report is judged at, which each seat's quiet time is measured to
 * @param idleAfterMs how long a seat's last call may be past and the seat still read `working`
 * @param clockMs the clock the one wait on the app is measured by, so the list and the pictures share it
 * @returns the rows and every diagnostic
 */
export async function readAppSessionWatchRows({
  home,
  pin,
  transport,
  nowMs,
  idleAfterMs,
  clockMs,
}: {
  home: string;
  pin: SupervisorPinRecord | undefined;
  transport: AppTransport;
  nowMs: number;
  idleAfterMs: number;
  clockMs: () => number;
}): Promise<AppSessionWatchReport> {
  const text = readSessionLogTextChecked({ home });
  if (text.isErr()) {
    return { diagnostics: [`${text.error.join("; ")}, so no app seat is in this report — not zero of them`], rows: [] };
  }
  const parsed = parseSessionLog({ text: text.value });
  const askedAtMs = clockMs();
  const listed = await readAppSessions({ timeoutMs: WATCH_LIST_TIMEOUT_MS, transport });
  const remainingMs = WATCH_LIST_TIMEOUT_MS - (clockMs() - askedAtMs);
  const appSeats: AppSeatsRead = listed.isOk()
    ? { kind: "read", snapshots: listed.value }
    : { kind: "unreachable", why: harnessFailureWords({ error: listed.error }) };
  const joined = appSessionWatchRows({ appSeats, ledger: foldSessions({ events: parsed.events }), pin });
  const active = withAppSeatActivity({
    activity: await seatActivity({
      remainingMs,
      rows: joined.rows.filter((row) => row.signal !== "app-ended"),
      transport,
    }),
    idleAfterMs,
    nowMs,
    rows: joined.rows,
  });
  const report = { diagnostics: [...joined.diagnostics, ...active.diagnostics], rows: active.rows };
  if (parsed.unreadable.length === 0) {
    return report;
  }
  const unread = `the session ledger has ${String(parsed.unreadable.length)} line(s) that do not read (line ${parsed.unreadable.join(", ")}), so an app seat one of them opened or closed may be missing or wrongly kept here`;
  return { ...report, diagnostics: [unread, ...report.diagnostics] };
}
