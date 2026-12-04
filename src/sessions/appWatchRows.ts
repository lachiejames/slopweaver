/**
 * `session watch`'s rows for the seats the desktop app hosts, and which row of either harness is the supervisor.
 * Pure: the folded session ledger, the app's own `list` answer and the pin record in, rows and diagnostics out.
 *
 * ## Membership is the ledger's; the state is the app's
 *
 * A seat the app hosts fires no cmux hook, so the event fold `sessionWatchRows` reads never sees it. Its row comes
 * from two records instead, joined by the HANDLE (`app:<id>`): every OPEN session-ledger row the app harness wrote,
 * and the snapshot the app's own read-only `list` request returns for that handle. The ledger says which seats are
 * this fleet's; the app says what each is doing. Its `state` alone undercounts: `running` is set only by a turn the
 * app itself submitted (`desktop/src/sessionEcho.ts`), so a seat woken by a peer message or a task notification runs
 * its tool calls while reading `idle`. Each joined seat's read-only picture therefore adds three facts — a call in
 * flight, the last call's instant, the call count — and an idle seat with a call in flight or within the idle window
 * reads `working` (`./appSeatActivity.ts`). The app's id for a session is not its vendor transcript id (the two are
 * minted apart, `desktop/src/sessionLaunch.ts`), and the app's wire never carries the latter, so an app row names no
 * `sessionId` and no `sessionTitle`; its title is the one the app holds.
 *
 * ## What the join cannot establish is said, never drawn
 *
 * A ledger row the app does not list, a listed live session the ledger holds no open row for, two rows under one
 * handle, a snapshot whose ledger key or own identity disagrees with the row, and an app that could not be read at
 * all each become one diagnostic sentence and no row. An unread app is never zero seats: the Fleet page renders the
 * report's diagnostics as words, so the owner sees why the count may be short.
 */
import { parseStrictIsoInstantMs } from "#lib/date.js";
import { APP_SESSION_HANDLE_PREFIX, type AppSessionSnapshot } from "../sessionHarness/appProtocol.js";
import { appEndedRow } from "./appEndedRow.js";
import type { SessionItem } from "./session.js";
import { appHeldPin, cmuxHeldPin, type SupervisorPinRecord } from "./supervisorPin.js";
import type { SupervisorPinDisposition } from "./supervisorPinStore.js";
import { compareSessionWatchRows, type SessionWatchRow } from "./watchReport.js";

/** What reading the desktop app's sessions came to: its whole `list` answer, or why it could not be had. */
export type AppSeatsRead =
  | { readonly kind: "read"; readonly snapshots: readonly AppSessionSnapshot[] }
  | { readonly kind: "unreachable"; readonly why: string };

/** The app seats' rows, and every sentence saying what the join could not establish. */
export interface AppSessionWatchReport {
  readonly rows: readonly SessionWatchRow[];
  readonly diagnostics: readonly string[];
}

/** The states a hosted session can be in that make it a seat: a turn running or about to, or waiting for the next. */
const SEAT_SIGNAL: Readonly<Partial<Record<AppSessionSnapshot["state"], "working" | "idle">>> = {
  idle: "idle",
  running: "working",
  starting: "working",
};

/**
 * Whether a row is the supervisor: kept as the inventory read it when it already said so or could not say (an
 * unmapped row's `undefined`), otherwise true when the pin record names this very seat.
 *
 * @returns the row's `manager`
 */
function pinnedManager({
  row,
  pin,
  harness,
}: {
  row: SessionWatchRow;
  pin: SupervisorPinRecord | undefined;
  harness: "cmux" | "app";
}): boolean | undefined {
  if (row.manager !== false || pin === undefined) {
    return row.manager;
  }
  const app = appHeldPin({ pin });
  if (app !== undefined) {
    return harness === "app" && row.workspaceId === `${APP_SESSION_HANDLE_PREFIX}${app.appSessionId}`;
  }
  return harness === "cmux" && cmuxHeldPin({ pin })?.workspaceId === row.workspaceId;
}

/**
 * Each row with the supervisor marked off the pin record, for BOTH kinds of chair: a cmux-held pin marks the mapped
 * workspace it names, an app-held pin marks the `app:` row it names, and neither marks a row of the other kind. A row
 * the cmux inventory already marked pinned stays marked — a hand-pinned workspace the record never registered — and
 * an unmapped row's `manager` stays unread, since the workspace the pin names is no longer there. Which harness the
 * rows came from is said, never read off the id: a cmux workspace id is any string, and one could spell `app:<id>`.
 *
 * @param pin the recorded pin, `undefined` when none is recorded or it could not be read
 * @param harness which harness every one of these rows came from; a pin marks only a row of its own chair's kind
 * @returns the rows, the supervisor's marked
 */
export function withPinnedSupervisor({
  rows,
  pin,
  harness,
}: {
  rows: readonly SessionWatchRow[];
  pin: SupervisorPinRecord | undefined;
  harness: "cmux" | "app";
}): readonly SessionWatchRow[] {
  return rows.map((row): SessionWatchRow => {
    const manager = pinnedManager({ harness, pin, row });
    return manager === row.manager ? row : { ...row, manager };
  });
}

/**
 * The pin record a watch marks the supervisor off, and the sentence for a pin file it could not trust. An absent pin
 * says nothing: no supervisor holding the pin is a fact the report's rows already show, not a failure to read.
 *
 * @returns the record, `undefined` when none is usable, and any diagnostic
 */
export function watchPinOf({ disposition }: { disposition: SupervisorPinDisposition }): {
  readonly pin: SupervisorPinRecord | undefined;
  readonly diagnostics: readonly string[];
} {
  if (disposition.kind === "pin") {
    return { diagnostics: [], pin: disposition.record };
  }
  if (disposition.kind === "absent") {
    return { diagnostics: [], pin: undefined };
  }
  return {
    diagnostics: [`${disposition.why}, so which seat is the supervisor is read only off a pinned cmux title`],
    pin: undefined,
  };
}

/**
 * One watch list out of both harnesses: the cmux rows with the supervisor marked off the pin, the app seats beside
 * them, in the one order every watch list takes.
 *
 * @param cmuxRows the cmux inventory's rows, walls already marked
 * @param appRows the app seats' rows, already marked
 * @param pin the recorded supervisor pin, `undefined` when none is usable
 * @returns every row, sorted
 */
export function bothHarnessRows({
  cmuxRows,
  appRows,
  pin,
}: {
  cmuxRows: readonly SessionWatchRow[];
  appRows: readonly SessionWatchRow[];
  pin: SupervisorPinRecord | undefined;
}): readonly SessionWatchRow[] {
  return [...withPinnedSupervisor({ harness: "cmux", pin, rows: cmuxRows }), ...appRows].toSorted((left, right) =>
    compareSessionWatchRows({ left, right }),
  );
}

/** Adds one value to the list a key already holds, starting the list when the key holds none. */
function addUnder<T>({ byKey, key, value }: { byKey: Map<string, T[]>; key: string; value: T }): void {
  const held = byKey.get(key);
  if (held === undefined) {
    byKey.set(key, [value]);
    return;
  }
  held.push(value);
}

/** Every open ledger row the app harness opened under an `app:` handle, keyed by that handle. */
function openAppRows({ ledger }: { ledger: readonly SessionItem[] }): ReadonlyMap<string, readonly SessionItem[]> {
  const byHandle = new Map<string, SessionItem[]>();
  for (const row of ledger) {
    const handle = row.workspaceRef;
    if (row.status !== "open" || row.harness !== "app" || handle?.startsWith(APP_SESSION_HANDLE_PREFIX) !== true) {
      continue;
    }
    addUnder({ byKey: byHandle, key: handle, value: row });
  }
  return byHandle;
}

/** Every snapshot the app listed, keyed by its handle. */
function listedByHandle({
  snapshots,
}: {
  snapshots: readonly AppSessionSnapshot[];
}): ReadonlyMap<string, readonly AppSessionSnapshot[]> {
  const byHandle = new Map<string, AppSessionSnapshot[]>();
  for (const snapshot of snapshots) {
    addUnder({ byKey: byHandle, key: snapshot.handle, value: snapshot });
  }
  return byHandle;
}

/** The sentence for an app that could not be read, by how many seats the ledger says it should be hosting. */
function unreachableSentence({ why, open, ended }: { why: string; open: number; ended: number }): string {
  if (open === 0 && ended > 0) {
    return `the desktop app could not be read (${why}); every app seat the session ledger holds open was ended by its quit`;
  }
  if (open === 0) {
    return `the desktop app could not be read (${why}); the session ledger holds no app seat open`;
  }
  if (open === 1) {
    return `the desktop app could not be read (${why}), so the 1 app seat the session ledger holds open is not in this report — not zero of them`;
  }
  return `the desktop app could not be read (${why}), so the ${String(open)} app seats the session ledger holds open are not in this report — not zero of them`;
}

/**
 * One joined seat as its row, or the sentence saying why it is not one.
 *
 * @returns the row, or the diagnostic
 */
function joinedRow({
  handle,
  ledgerRow,
  snapshot,
}: {
  handle: string;
  ledgerRow: SessionItem;
  snapshot: AppSessionSnapshot;
}): { readonly row: SessionWatchRow } | { readonly diagnostic: string } {
  if (snapshot.handle !== `${APP_SESSION_HANDLE_PREFIX}${snapshot.sessionId}`) {
    return {
      diagnostic: `the desktop app lists ${handle} under session id ${snapshot.sessionId}, which is not that handle's, so it is left out of the seats`,
    };
  }
  if (snapshot.ledgerKey !== ledgerRow.sessionKey) {
    return {
      diagnostic: `the desktop app holds ${handle} under ledger key ${snapshot.ledgerKey}, not the session ledger's ${ledgerRow.sessionKey}, so it is left out of the seats`,
    };
  }
  const signal = SEAT_SIGNAL[snapshot.state];
  if (signal === undefined) {
    return { diagnostic: `app session ${handle} is ${snapshot.state}, so it is left out of the seats` };
  }
  const openedMs = parseStrictIsoInstantMs({ text: snapshot.openedAtIso });
  if (openedMs === undefined) {
    return {
      diagnostic: `the desktop app gave ${handle} the opening instant ${JSON.stringify(snapshot.openedAtIso)}, which names no instant, so it is left out of the seats`,
    };
  }
  return {
    row: {
      activityMeasured: false,
      attentionKind: undefined,
      cwd: snapshot.directory,
      host: snapshot.vendor,
      lastActivityAtIso: undefined,
      lastEventName: `desktop app state: ${snapshot.state}`,
      manager: false,
      mapped: true,
      openedAtIso: new Date(openedMs).toISOString(),
      quietMinutes: 0,
      sessionId: undefined,
      sessionTitle: undefined,
      signal,
      title: snapshot.title,
      toolCalls: 0,
      toolCallsMeasured: false,
      workspaceId: handle,
      workspaceRef: handle,
    },
  };
}

/**
 * The rows for every seat the desktop app hosts: each open `app:` ledger row joined by its handle to the app's own
 * snapshot, `starting` and `running` read as `working` and `idle` as `idle`, the supervisor marked off the pin, in the
 * one order every watch list takes. A seat whose join fails, or that is stopping, closed or failed, is a diagnostic
 * and no row.
 *
 * @param ledger the folded session ledger, every status
 * @param appSeats the app's whole `list` answer, or why it could not be read
 * @param pin the recorded supervisor pin, `undefined` when none is recorded or it could not be read
 * @returns the rows and the diagnostics
 */
export function appSessionWatchRows({
  ledger,
  appSeats,
  pin,
}: {
  ledger: readonly SessionItem[];
  appSeats: AppSeatsRead;
  pin: SupervisorPinRecord | undefined;
}): AppSessionWatchReport {
  const open = openAppRows({ ledger });
  if (appSeats.kind === "unreachable") {
    const ended = [...open].flatMap(([handle, ledgerRows]) => {
      const row = appEndedRow({ handle, ledgerRows });
      return row === undefined ? [] : [row];
    });
    return {
      diagnostics: [unreachableSentence({ ended: ended.length, open: open.size - ended.length, why: appSeats.why })],
      rows: withPinnedSupervisor({ harness: "app", pin, rows: ended }).toSorted((left, right) =>
        compareSessionWatchRows({ left, right }),
      ),
    };
  }
  const listed = listedByHandle({ snapshots: appSeats.snapshots });
  const rows: SessionWatchRow[] = [];
  const diagnostics: string[] = [];
  for (const [handle, ledgerRows] of open) {
    const seat = seatForHandle({ handle, ledgerRows, snapshots: listed.get(handle) });
    diagnostics.push(...seat.diagnostics);
    if (seat.row !== undefined) {
      rows.push(seat.row);
    }
  }
  diagnostics.push(...unledgeredSeats({ listed, open }));
  return {
    diagnostics,
    rows: withPinnedSupervisor({ harness: "app", pin, rows }).toSorted((left, right) =>
      compareSessionWatchRows({ left, right }),
    ),
  };
}

/**
 * One open handle's row, or the sentences saying why it has none: unlisted, ambiguous, or a join that fails. A
 * directory the ledger and the app disagree on still draws the row, under the app's, and says so.
 *
 * @returns the row when there is one, and every diagnostic
 */
function seatForHandle({
  handle,
  ledgerRows,
  snapshots,
}: {
  handle: string;
  ledgerRows: readonly SessionItem[];
  snapshots: readonly AppSessionSnapshot[] | undefined;
}): { readonly row: SessionWatchRow | undefined; readonly diagnostics: readonly string[] } {
  if (snapshots === undefined) {
    const ended = appEndedRow({ handle, ledgerRows });
    if (ended !== undefined) {
      return { diagnostics: [], row: ended };
    }
    return {
      diagnostics: [
        `the session ledger holds ${handle} open but the desktop app does not list it, so it is left out of the seats`,
      ],
      row: undefined,
    };
  }
  const [ledgerRow] = ledgerRows;
  const [snapshot] = snapshots;
  const ambiguous = ledgerRows.length > 1 || snapshots.length > 1;
  if (ambiguous || ledgerRow === undefined || snapshot === undefined) {
    return {
      diagnostics: [
        `${handle} is held by ${String(ledgerRows.length)} open ledger rows and listed ${String(snapshots.length)} times by the desktop app, so which seat it is cannot be said and it is left out of the seats`,
      ],
      row: undefined,
    };
  }
  const joined = joinedRow({ handle, ledgerRow, snapshot });
  if ("diagnostic" in joined) {
    return { diagnostics: [joined.diagnostic], row: undefined };
  }
  if (ledgerRow.cwd === undefined || ledgerRow.cwd === snapshot.directory) {
    return { diagnostics: [], row: joined.row };
  }
  return {
    diagnostics: [
      `the session ledger opened ${handle} in ${ledgerRow.cwd} but the desktop app says it runs in ${snapshot.directory}; the row shows the app's`,
    ],
    row: joined.row,
  };
}

/** A sentence for each live session the app hosts that the session ledger holds no open row for. */
function unledgeredSeats({
  listed,
  open,
}: {
  listed: ReadonlyMap<string, readonly AppSessionSnapshot[]>;
  open: ReadonlyMap<string, readonly SessionItem[]>;
}): readonly string[] {
  return [...listed]
    .filter(
      ([handle, snapshots]) =>
        !open.has(handle) && snapshots.some((snapshot) => SEAT_SIGNAL[snapshot.state] !== undefined),
    )
    .map(
      ([handle]) =>
        `the desktop app hosts ${handle}, which the session ledger holds no open row for, so it is left out of the seats`,
    );
}
