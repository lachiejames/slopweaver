/**
 * The `session watch` row for an app seat the desktop app's own quit ended: built from the ledger row the quit's
 * `app-quit` event marked, since the app that hosted the seat no longer lists it.
 */
import type { SessionItem } from "./session.js";
import type { SessionWatchRow } from "./watchReport.js";

/**
 * The `app-ended` row for a handle the app does not list, when every open ledger row holding it carries the app quit
 * that ended it — so the chair reads which seats a restart took and respawns each, instead of a sentence saying the
 * app no longer lists one. One handle is one seat, so rows duplicated under it draw one row, from the latest of them.
 * `undefined` when any row under the handle carries no quit mark: that stays the diagnostic it always was.
 *
 * @param handle the `app:<id>` handle the row is drawn under
 * @param ledgerRows every open ledger row holding that handle, in ledger order
 * @returns the row, or `undefined`
 */
export function appEndedRow({
  handle,
  ledgerRows,
}: {
  handle: string;
  ledgerRows: readonly SessionItem[];
}): SessionWatchRow | undefined {
  const ledgerRow = ledgerRows.at(-1);
  if (ledgerRow?.appQuit === undefined || ledgerRows.some((row) => row.appQuit === undefined)) {
    return undefined;
  }
  const { appQuit } = ledgerRow;
  return {
    activityMeasured: false,
    appQuit: {
      atIso: appQuit.atIso,
      reason: appQuit.reason,
      ...(appQuit.updateId === undefined ? {} : { updateId: appQuit.updateId }),
    },
    attentionKind: undefined,
    cwd: ledgerRow.cwd,
    host: undefined,
    lastActivityAtIso: undefined,
    lastEventName: `desktop app ${appQuit.reason}`,
    manager: false,
    mapped: true,
    openedAtIso: ledgerRow.spawnedIso,
    quietMinutes: 0,
    sessionId: undefined,
    sessionTitle: undefined,
    signal: "app-ended",
    title: ledgerRow.slug,
    toolCalls: 0,
    toolCallsMeasured: false,
    workspaceId: handle,
    workspaceRef: handle,
  };
}
