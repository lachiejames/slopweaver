/**
 * `session close-done`'s judgement over the rows the desktop app hosts — pure. The cmux plan (`./closeDone.ts`)
 * leaves these out, because no cmux workspace ever pairs to an app session and it would read every one as drifted.
 *
 * An app row is judged on the app's own lifecycle (`../sessionHarness/appLifecycle.ts`), never on a screen:
 *
 * - a session the app reads `absent` or `failed` is over, so its ledger row is closed and nothing else is touched;
 * - a run seat whose run is done (`./dispatchDoneEvidence.ts`'s evidence for its slug) is a close candidate, closed
 *   only once two looks both read it idle (`twoIdleLooks`), and through the guarded harness, so the lifetime tripwire
 *   holds it while its pull request is open;
 * - every other row is kept: a working seat with no done evidence parks itself (`handover park`), and an app row with
 *   no slug answers to nothing this sweep can judge.
 */
import type { AppLifecycle } from "../sessionHarness/appLifecycle.js";
import type { DoneEvidence } from "./dispatchDoneEvidence.js";
import type { SessionItem } from "./session.js";

/** What one look at an app row decided. */
export type AppRowDecision =
  | { readonly kind: "drift"; readonly lifecycle: "absent" | "failed" }
  | { readonly kind: "candidate"; readonly evidence: DoneEvidence }
  | { readonly kind: "kept"; readonly reason: "working" | "no-slug" };

/**
 * Decide one app row from the app's first look at its session and the run's done evidence.
 *
 * @param row the open ledger row
 * @param lifecycle where the app says the row's session is
 * @param evidenceFor reads one slug's done evidence — a plain function, so this never touches disk
 * @returns drift, close candidate, or kept with why
 */
export function decideAppRow({
  row,
  lifecycle,
  evidenceFor,
}: {
  row: SessionItem;
  lifecycle: AppLifecycle;
  evidenceFor: (args: { readonly slug: string }) => DoneEvidence | undefined;
}): AppRowDecision {
  if (lifecycle === "absent" || lifecycle === "failed") {
    return { kind: "drift", lifecycle };
  }
  if (row.slug === undefined) {
    return { kind: "kept", reason: "no-slug" };
  }
  const evidence = evidenceFor({ slug: row.slug });
  if (evidence === undefined) {
    return { kind: "kept", reason: "working" };
  }
  return { evidence, kind: "candidate" };
}

/** How the sweep ended for one app row. */
export type AppCloseDoneOutcome =
  | { readonly kind: "closed"; readonly row: SessionItem; readonly handle: string }
  | { readonly kind: "held"; readonly row: SessionItem; readonly handle: string; readonly detail: string }
  | { readonly kind: "close-failed"; readonly row: SessionItem; readonly handle: string; readonly reason: string }
  | {
      readonly kind: "drift-closed";
      readonly row: SessionItem;
      readonly handle: string;
      readonly lifecycle: "absent" | "failed";
    }
  | {
      readonly kind: "kept";
      readonly row: SessionItem;
      readonly reason: "working" | "no-slug" | "no-session-id" | "unreadable";
      readonly detail?: string;
    };

/** The keep reasons that print no line: the working fleet, listed every tick, is the wall rule 7 refuses. */
const QUIET: ReadonlySet<string> = new Set(["working"]);

/** The name a row is reported under: its slug, else its key. */
function rowName({ row }: { row: SessionItem }): string {
  if (row.slug === undefined) {
    return row.sessionKey;
  }
  return row.slug;
}

/**
 * One line for one app row's outcome, or `undefined` for a seat that is simply working.
 *
 * @param outcome how the sweep ended for the row
 * @param dryRun whether the sweep only reported what it would do
 * @returns the line, or `undefined`
 */
export function renderAppCloseDoneOutcome({
  outcome,
  dryRun,
}: {
  outcome: AppCloseDoneOutcome;
  dryRun: boolean;
}): string | undefined {
  const verb = dryRun ? "would close" : "closed";
  const name = rowName({ row: outcome.row });
  switch (outcome.kind) {
    case "closed":
      return `${verb} ${outcome.handle} ${name} — run done, idle on two looks`;
    case "held":
      return `held ${outcome.handle} ${name} — run done, but ${outcome.detail}`;
    case "close-failed":
      return `FAILED to close ${outcome.handle} ${name} — ${outcome.reason}`;
    case "drift-closed":
      return `${verb} ledger row ${outcome.handle} ${name} — the app reads the session ${outcome.lifecycle}`;
    case "kept": {
      if (QUIET.has(outcome.reason)) {
        return undefined;
      }
      const detail = outcome.detail === undefined ? "" : `: ${outcome.detail}`;
      return `kept app row ${name} — ${outcome.reason}${detail}`;
    }
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

/**
 * The app half of the summary line, or `undefined` when the sweep met no app row.
 *
 * @param outcomes every app row's outcome
 * @param dryRun whether the sweep only reported what it would do
 * @returns the clause the summary appends
 */
export function appCloseDoneSummary({
  outcomes,
  dryRun,
}: {
  outcomes: readonly AppCloseDoneOutcome[];
  dryRun: boolean;
}): string | undefined {
  if (outcomes.length === 0) {
    return undefined;
  }
  const count = ({ kind }: { kind: AppCloseDoneOutcome["kind"] }): number =>
    outcomes.filter((outcome) => outcome.kind === kind).length;
  const verb = dryRun ? "would close" : "closed";
  const parts = [
    `${verb} ${String(count({ kind: "closed" }))} done app session(s)`,
    `${String(count({ kind: "drift-closed" }))} ended app row(s)`,
    `held ${String(count({ kind: "held" }))}`,
    `kept ${String(count({ kind: "kept" }))}`,
  ];
  const failed = count({ kind: "close-failed" });
  if (failed > 0) {
    parts.push(`${String(failed)} FAILED`);
  }
  return `app: ${parts.join(", ")}`;
}
