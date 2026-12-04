/**
 * Which desktop-app session a Codex run writer was dispatched into — `RunWriter.appSessionId`, folded by
 * `./runOwner.ts` from the journal's `dispatched` lines.
 *
 * A Codex thread has no live registry of its own, so the app session it was dispatched into is the one thing the app
 * and the session ledger can later witness gone (`./writerLiveness.ts`). The binding is deliberately narrow: only the
 * first identity line the dispatched session writes takes it, and never a `resumed` line, because a resume may come
 * from any session and a stranger bound to another session's dispatch could be called dead while it is live.
 *
 * Pure: events in, an id or a writer out.
 */

import { APP_SESSION_HANDLE_PREFIX } from "../sessionHarness/appProtocol.js";
import type { RunEvent } from "./ledger.js";
import type { RunWriter } from "./runOwner.js";

/**
 * The app's own session id a dispatch target names.
 *
 * @param target a `dispatched` line's target, in either harness's handle form
 * @returns the id after `app:`, or `undefined` for a cmux target, a bare prefix or no target
 */
export function appSessionIdOfTarget({ target }: { target: string | undefined }): string | undefined {
  if (target === undefined || !target.startsWith(APP_SESSION_HANDLE_PREFIX)) {
    return undefined;
  }
  const id = target.slice(APP_SESSION_HANDLE_PREFIX.length).trim();
  return id.length === 0 ? undefined : id;
}

/**
 * The app dispatch still pending at the end of `events`: the newest `dispatched` line no identity line answered
 * since. A dispatch to a cmux target, or none, leaves nothing pending.
 *
 * @param events journal events in order, typically those ahead of the current cycle's `started`
 * @returns the pending dispatch's app session id, or `undefined` when none is pending
 */
export function pendingDispatchedApp({ events }: { events: readonly RunEvent[] }): string | undefined {
  let pending: string | undefined;
  for (const event of events) {
    if (event.kind === "dispatched") {
      pending = appSessionIdOfTarget({ target: event.target });
    } else if (event.kind === "launched" || event.kind === "resumed" || event.kind === "claimed") {
      pending = undefined;
    }
  }
  return pending;
}

/**
 * The writer after one identity line, bound to the app dispatch that line answered. Only a CODEX `launched` or
 * `claimed` line takes a pending dispatch: it is the first identity the dispatched session writes. A `resumed` line
 * never takes one, and a same-session resume keeps the binding the writer already held (`./runWriterStep.ts`).
 *
 * @param dispatchedApp the app session id of the dispatch still pending, if any
 * @param event the identity line just folded
 * @param writer the writer that line produced
 * @returns that writer, carrying `appSessionId` only when this line takes the pending dispatch
 */
export function bindDispatchedApp({
  dispatchedApp,
  event,
  writer,
}: {
  dispatchedApp: string | undefined;
  event: Extract<RunEvent, { kind: "launched" | "resumed" | "claimed" }>;
  writer: RunWriter | undefined;
}): RunWriter | undefined {
  const takesDispatch = event.kind !== "resumed" && event.host === "codex";
  if (writer === undefined || dispatchedApp === undefined || !takesDispatch) {
    return writer;
  }
  return { ...writer, appSessionId: dispatchedApp };
}
