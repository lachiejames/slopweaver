/**
 * What quitting this app does to the sessions it hosts, said before and recorded after.
 *
 * Before: {@link workingSessionCount} is how many hosted sessions a press that quits the app would end mid-work, so the
 * Update button and menu item can name it. "Working" is the fleet page's own definition (`src/sessions/
 * appSeatActivity.ts`, mirrored here because the app is a separate project): a session `starting` or `running`, or
 * `idle` with a tool call in flight or its last call within the idle window — the app's `running` is set only by a
 * turn it submitted itself, so a seat woken by a peer message runs its calls while reading `idle`.
 *
 * After: {@link appQuitBatches} is the ONE `app-quit` event per session-ledger home the quit writes, naming each
 * session whose process group it ended and why (`update`, `relaunch`, `quit`). The app cannot import the ledger's
 * writer, so `sessionControlBoot.ts` hands each batch to the checkout's own `slopweaver session app-quit`, which decodes
 * it with the same strict reader the fold uses (`src/sessions/sessionEventDecode.ts`). Pure, bar the one quit cause
 * the update and relaunch paths set before they quit.
 */
import type { AppSessionSnapshot } from "./sessionControlProtocol";
import type { SessionRegistry } from "./sessionRegistryShape";

/** Why the app is quitting: an update the app launched, its own relaunch, or anything else. */
export type AppQuitReason = "update" | "relaunch" | "quit";

/** Why the app is quitting, and the update's id when an update quits it. */
export interface AppQuitCause {
  readonly reason: AppQuitReason;
  readonly updateId: string | undefined;
}

/** One hosted session a quit is about to end: its ledger key, the app's id for it, and the home its row lives under. */
export interface QuitSession {
  readonly sessionId: string;
  readonly ledgerKey: string;
  /** The state home the spawn named for the session's ledger row, `undefined` for the default home. */
  readonly ledgerHome: string | undefined;
}

/** One `app-quit` event, and the ledger home it goes to (`undefined` for the default home). */
export interface AppQuitBatch {
  readonly ledgerHome: string | undefined;
  readonly event: {
    readonly kind: "app-quit";
    readonly tsIso: string;
    readonly reason: AppQuitReason;
    readonly updateId?: string;
    readonly sessions: readonly { readonly sessionKey: string; readonly sessionId: string }[];
    /** On an update's default-home event only: how many ended sessions live in another home, absent when none do. */
    readonly elsewhere?: number;
  };
}

/** The idle window the fleet page reads a quiet seat by (`src/sessions/watchReport.ts` `DEFAULT_IDLE_MINUTES`). */
export const WORKING_IDLE_WINDOW_MS = 10 * 60_000;

/** The states a session counts as working in on their own. */
const WORKING_STATES: ReadonlySet<AppSessionSnapshot["state"]> = new Set(["starting", "running"]);

/**
 * How many hosted sessions are working now: `starting` or `running`, or `idle` with a call in flight or the last call
 * within {@link WORKING_IDLE_WINDOW_MS}. A stopping, closed or failed session is never counted — a press cannot end it.
 *
 * @param registry the hosted sessions
 * @param nowMs the instant quiet time is measured to
 * @returns the count
 */
export function workingSessionCount({ registry, nowMs }: { registry: SessionRegistry; nowMs: number }): number {
  let count = 0;
  for (const entry of registry.values()) {
    const { state } = entry.snapshot;
    if (WORKING_STATES.has(state)) {
      count += 1;
      continue;
    }
    if (state !== "idle") {
      continue;
    }
    if (entry.facts.inFlight.length > 0) {
      count += 1;
      continue;
    }
    const last = entry.facts.lastActivityAtIso;
    const lastMs = last === undefined ? Number.NaN : Date.parse(last);
    if (Number.isFinite(lastMs) && nowMs - lastMs < WORKING_IDLE_WINDOW_MS) {
      count += 1;
    }
  }
  return count;
}

/**
 * The `app-quit` events a quit writes: one per ledger home its ended sessions live under, each naming them. An update
 * quit always writes one to the default home, even naming no session, so the update's own record can say how many it
 * ended rather than leave the count unknown. The update verb reads only that home, so its event carries `elsewhere`, the
 * sessions whose rows live in another home; any other quit that ends nothing writes nothing.
 *
 * @param sessions the hosted sessions whose groups the quit ends
 * @param cause why the app quits
 * @param atIso the instant the quit began, stamped on every event
 * @returns the events, in a stable order: the default home first, then each other home by name
 */
export function appQuitBatches({
  sessions,
  cause,
  atIso,
}: {
  sessions: readonly QuitSession[];
  cause: AppQuitCause;
  atIso: string;
}): readonly AppQuitBatch[] {
  const byHome = new Map<string | undefined, QuitSession[]>();
  if (cause.reason === "update") {
    byHome.set(undefined, []);
  }
  for (const session of sessions) {
    const held = byHome.get(session.ledgerHome);
    if (held === undefined) {
      byHome.set(session.ledgerHome, [session]);
      continue;
    }
    held.push(session);
  }
  const named = [...byHome.keys()].filter((home): home is string => home !== undefined).toSorted();
  const homes: readonly (string | undefined)[] = byHome.has(undefined) ? [undefined, ...named] : named;
  return homes.map((ledgerHome): AppQuitBatch => {
    const ended = byHome.get(ledgerHome)!;
    const elsewhere = sessions.length - ended.length;
    const countsOthers = cause.reason === "update" && ledgerHome === undefined && elsewhere > 0;
    return {
      event: {
        kind: "app-quit",
        reason: cause.reason,
        sessions: ended.map((session) => ({ sessionId: session.sessionId, sessionKey: session.ledgerKey })),
        tsIso: atIso,
        ...(cause.reason === "update" && cause.updateId !== undefined ? { updateId: cause.updateId } : {}),
        ...(countsOthers ? { elsewhere } : {}),
      },
      ledgerHome,
    };
  });
}

/** Why this run of the app will quit, once an update or a relaunch has said so. */
let quitCause: AppQuitCause | undefined;

/**
 * Say why the app is about to quit, for the quit record — an update the app launched, or its own relaunch.
 *
 * @param cause the reason, and the update's id on an update
 */
export function markQuitCause({ cause }: { cause: AppQuitCause | undefined }): void {
  quitCause = cause;
}

/**
 * Why the app is quitting: what an update or relaunch said, else a plain quit.
 *
 * @returns the cause
 */
export function quitCauseNow(): AppQuitCause {
  if (quitCause === undefined) {
    return { reason: "quit", updateId: undefined };
  }
  return quitCause;
}
