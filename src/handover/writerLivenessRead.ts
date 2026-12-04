/**
 * The effectful half of a Codex writer's app witness (`./writerLiveness.ts`): one bounded read of the desktop app's
 * whole session list, and one checked read of the session ledger, each turned into its own measurement.
 *
 * Both legs fail CLOSED, so neither can manufacture a `dead`. The app leg is `hosted: false` only on an answered list
 * where the session is `absent` (never hosted by this run of the app, or `closed`); silence, a timeout or an
 * unreachable socket is unmeasurable. The ledger leg is unmeasurable when the ledger does not read or carries ONE
 * line this build could not decode, because that line could be a resume reopening the session; otherwise it is the
 * newest close naming the app session (by its harness id or its `app:<id>` ref) with no later resume of it.
 *
 * A whole-key close, naming neither, is not counted: it is the pre-harness shape and says nothing about which session
 * it meant. Missing it costs an `unknown`, never a wrong `dead`.
 */
import type { Result } from "#lib/result.js";
import { type Measured, measured, unmeasurable } from "../measurement/status.js";
import { readAppLifecycle } from "../sessionHarness/appHarness.js";
import { APP_SESSION_HANDLE_PREFIX } from "../sessionHarness/appProtocol.js";
import { APP_SOCKET_ROOT, type AppTransport, socketAppTransport } from "../sessionHarness/appSocketTransport.js";
import { parseSessionLog } from "../sessions/session.js";
import { readSessionLogTextChecked } from "../sessions/sessionStore.js";
import type { RunWriter } from "./runOwner.js";
import { appWitnessNotRead, type CodexAppWitness } from "./writerLiveness.js";

/**
 * The newest close the session ledger records for one app session with no later resume of it. Pure.
 *
 * @param text the session ledger's whole text, or why it did not read
 * @param appSessionId matched against a close line's `sessionId` or its `app:<id>` workspace reference
 * @returns the close instant, `undefined` when none stands, or why the ledger cannot answer
 */
export function ledgerCloseOf({
  text,
  appSessionId,
}: {
  text: Result<string>;
  appSessionId: string;
}): Measured<string | undefined> {
  if (text.isErr()) {
    return unmeasurable({ why: text.error.join("; ") });
  }
  const { events, unreadable } = parseSessionLog({ text: text.value });
  if (unreadable.length > 0) {
    return unmeasurable({
      why: `the session ledger has ${unreadable.length} line(s) this build could not decode (line ${unreadable.join(", ")})`,
    });
  }
  const handle = `${APP_SESSION_HANDLE_PREFIX}${appSessionId}`;
  let closedAtIso: string | undefined;
  for (const event of events) {
    if (event.kind === "closed" && (event.sessionId === appSessionId || event.workspaceRef === handle)) {
      closedAtIso = event.tsIso;
    } else if (event.kind === "resumed" && event.sessionId === appSessionId) {
      closedAtIso = undefined;
    }
  }
  return measured({ value: closedAtIso });
}

/**
 * Read the app witness for a writer through injected seams: the app's transport and the ledger text.
 *
 * @param writer the run's current writer
 * @param transport the app's control-plane channel — the socket in production, a plain fake in a test
 * @param readLedgerText the session ledger's text, read once
 * @returns the witness; `not-read` for a writer bound to no app dispatch, so no socket is opened for it
 */
export async function readCodexAppWitnessThrough({
  writer,
  transport,
  readLedgerText,
}: {
  writer: RunWriter;
  transport: AppTransport;
  readLedgerText: () => Result<string>;
}): Promise<CodexAppWitness> {
  const appSessionId = writer.appSessionId;
  if (writer.host !== "codex" || appSessionId === undefined) {
    return appWitnessNotRead({ surface: "a writer bound to no desktop-app dispatch" });
  }
  const lifecycle = await readAppLifecycle({ sessionId: appSessionId, transport });
  const hosted: Measured<boolean> = lifecycle.isErr()
    ? unmeasurable({ why: lifecycle.error.message })
    : measured({ value: lifecycle.value !== "absent" });
  return {
    appSessionId,
    closedAtIso: ledgerCloseOf({ appSessionId, text: readLedgerText() }),
    hosted,
    kind: "read",
  };
}

/**
 * Read the app witness for a writer over the real app socket and the real session ledger.
 *
 * @param writer the run's current writer
 * @param home the state home whose session ledger is read; the resolved home when absent
 * @returns the witness
 */
export async function readCodexAppWitness({
  writer,
  home,
}: {
  writer: RunWriter;
  home: string | undefined;
}): Promise<CodexAppWitness> {
  return readCodexAppWitnessThrough({
    readLedgerText: () => readSessionLogTextChecked(home === undefined ? {} : { home }),
    transport: socketAppTransport({ root: APP_SOCKET_ROOT }),
    writer,
  });
}
