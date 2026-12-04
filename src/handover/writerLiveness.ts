/**
 * Whether the session a run journal names as its writer is still alive — the one classifier every surface uses.
 *
 * This used to live as a private function inside the claim CLI, which meant the ONLY verb that knew a dead
 * holder was claimable was `claim` itself: `release`, `abandon`, `finish`, `resume` and the hook brief all
 * rendered a stand-off that told the reader to release in the owning session — impossible when that session is
 * dead. Extracting the classifier lets every renderer share one verdict instead of each surface re-deriving
 * (and disagreeing about) what "gone" means.
 *
 * The decision tree is deliberately host-aware:
 *
 * - A HOSTLESS journal (predates host-labelled ownership) has no registry to check, so a dead OS pid is the only
 *   signal available. An alive-or-absent pid proves nothing — the recorded pid belongs to whichever short-lived
 *   CLI process wrote the line, so "alive" may be a recycled pid and "absent" is just an old journal.
 * - A CODEX writer is `live` when a Codex process holds its thread's rollout or writer lock open. Codex has no
 *   live-thread registry, so absence of an open file proves nothing ({@link ../measurement/codexSessions}), and a
 *   Codex writer is `dead` only on TWO positive witnesses about the desktop-app session it was dispatched into
 *   (`RunWriter.appSessionId`): the app answers that it does not host that session, AND the session ledger records
 *   that session closed after the writer launched. Either alone is `unknown`: the app's list forgets a session on a
 *   restart, and a close line alone does not say the session stopped writing. A writer bound to no app dispatch,
 *   an app that did not answer, a ledger that did not read, or a close at or before the launch is `unknown`, each
 *   naming the leg it lacked. Its recorded pid is never consulted.
 * - A CLAUDE CODE writer is judged by the live-session registry, where presence proves life and absence proves
 *   death only when every registry file decoded — see {@link ../measurement/sessions}.
 *
 * Pure: every effect (the pid probe, the registry read, the Codex open-file scan and the app witness) is injected.
 * The app witness is a value MEASURED AHEAD by the caller, because the app answers over a socket and this
 * classifier is synchronous: an async verb reads it (`./writerLivenessRead.ts`), and a synchronous surface passes
 * {@link appWitnessNotRead}, which keeps its Codex verdict `unknown` exactly as before. That is stated residue: a
 * surface that does not read the witness cannot call a gone Codex writer dead — `handover claim` reads it.
 */

import type { CodexThreadObservation } from "../measurement/codexSessions.js";
import type { Measured } from "../measurement/status.js";
import type { RunWriter, WriterLiveness } from "./runOwner.js";

/**
 * What was read about the desktop-app session a Codex writer was dispatched into, read once by the caller.
 * `not-read` is a surface that never asked; `read` carries each witness as its own measurement.
 */
export type CodexAppWitness =
  | { readonly kind: "not-read"; readonly why: string }
  | {
      readonly kind: "read";
      /** The app session the witnesses are about — checked against the writer's own binding. */
      readonly appSessionId: string;
      /** Whether the app's whole session list still holds it in any state, or why the list did not read. */
      readonly hosted: Measured<boolean>;
      /** The newest close the session ledger records for it with no later resume, `undefined` when none. */
      readonly closedAtIso: Measured<string | undefined>;
    };

/**
 * The witness a surface that does not read the app passes: it keeps every Codex verdict `unknown`.
 *
 * @param surface the surface not reading it, named in the verdict's reason
 * @returns the not-read witness
 */
export function appWitnessNotRead({ surface }: { surface: string }): CodexAppWitness {
  return { kind: "not-read", why: `${surface} does not read the desktop app's witness of a Codex writer` };
}

/**
 * Classify a run writer's liveness from injected pid and registry evidence.
 *
 * @param writer the journal's current writer
 * @param processAlive whether an OS pid is alive — consulted only for hostless legacy journals
 * @param sessionLive whether a session id is in the live registry — consulted only for Claude Code writers
 * @param codexThread what Codex's open files say about a thread — consulted only for Codex writers
 * @param codexApp what the app and the session ledger said about a Codex writer's dispatched app session
 * @returns the three-way verdict; `unknown` always carries why the measurement fell short
 */
export function classifyWriterLiveness({
  writer,
  processAlive,
  sessionLive,
  codexThread,
  codexApp,
}: {
  writer: RunWriter;
  processAlive: (args: { pid: number }) => boolean;
  sessionLive: (args: { sessionId: string }) => Measured<boolean>;
  codexThread: (args: { threadId: string }) => CodexThreadObservation;
  codexApp: CodexAppWitness;
}): WriterLiveness {
  if (writer.host === undefined) {
    return writer.pid !== undefined && !processAlive({ pid: writer.pid })
      ? { kind: "dead" }
      : { kind: "unknown", why: "the journal predates host-labelled ownership" };
  }
  if (writer.host === "codex") {
    const observed = codexThread({ threadId: writer.sessionId });
    if (observed.kind === "live") {
      return { kind: "live" };
    }
    return codexAppVerdict({ codexApp, threadWhy: observed.why, writer });
  }
  if (writer.host !== "claude-code") {
    return { kind: "unknown", why: "the journal predates host-labelled ownership" };
  }
  const verdict = sessionLive({ sessionId: writer.sessionId });
  if (!verdict.known) {
    return { kind: "unknown", why: verdict.why };
  }
  return verdict.value ? { kind: "live" } : { kind: "dead" };
}

/**
 * A Codex writer no open file proved live: `dead` only when the app and the ledger both witness its dispatched app
 * session gone after it launched, otherwise `unknown` naming the open-file reason and the leg that fell short.
 */
function codexAppVerdict({
  writer,
  codexApp,
  threadWhy,
}: {
  writer: RunWriter;
  codexApp: CodexAppWitness;
  threadWhy: string;
}): WriterLiveness {
  const gap = codexAppGap({ codexApp, writer });
  return gap === undefined ? { kind: "dead" } : { kind: "unknown", why: `${threadWhy}; ${gap}` };
}

/** Which witness leg is missing for a Codex writer, or `undefined` when both prove its app session gone. */
function codexAppGap({ writer, codexApp }: { writer: RunWriter; codexApp: CodexAppWitness }): string | undefined {
  if (writer.appSessionId === undefined) {
    return "no desktop-app dispatch is bound to this writer, so nothing can witness it gone";
  }
  const label = `app:${writer.appSessionId}`;
  if (codexApp.kind === "not-read") {
    return codexApp.why;
  }
  if (codexApp.appSessionId !== writer.appSessionId) {
    return `the app witness read was about app:${codexApp.appSessionId}, not this writer's ${label}`;
  }
  if (!codexApp.hosted.known) {
    return `whether the desktop app still hosts ${label} could not be read (${codexApp.hosted.why})`;
  }
  if (codexApp.hosted.value) {
    return `the desktop app still lists ${label}`;
  }
  if (!codexApp.closedAtIso.known) {
    return `whether the session ledger records ${label} closed could not be read (${codexApp.closedAtIso.why})`;
  }
  const closedAtIso = codexApp.closedAtIso.value;
  if (closedAtIso === undefined) {
    return `the desktop app does not list ${label}, but the session ledger records no close of it`;
  }
  if (!(Date.parse(closedAtIso) > Date.parse(writer.atIso))) {
    return `the session ledger closed ${label} at ${closedAtIso}, not after this writer launched at ${writer.atIso}`;
  }
  return undefined;
}
