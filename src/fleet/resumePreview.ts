/**
 * What `slopweaver fleet resume --dry-run` says a recovery pass WOULD do, and which seat `fleet resume <seat>` names —
 * as values, apart from the reads that fill them (`../cli/commands/fleet/resumeRead.ts`).
 *
 * ## A forecast of one instant, never a promise
 *
 * The preview reads the fleet once, without the fleet lock or any seat's reseat lock, and acts on nothing. The real
 * pass reads each seat again under its lock, so a wall can clear, a tab can warm, a route can change and an app seat
 * can come back between the two. Two things it cannot know at all: whether a relaunched chair will stand to be asked
 * to catch up, and whether an earlier worker's relaunch fails after its stop, which holds every later one. Each
 * worker is shown with the action its OWN state leads to, and {@link PREVIEW_LIMITATIONS} says the rest in the output
 * itself rather than in a note somewhere else.
 *
 * ## Naming one seat
 *
 * `supervisor` names the chair on either host. A cmux worker is named by its board slug when a doc pairs to it, and by
 * its exact `workspace:N` ref always; an app worker by its slug. A name matching nothing, or more than one seat, is
 * refused with every name that would have matched — never a fall back to every seat.
 *
 * Pure.
 */

import type { ReseatWall } from "../sessions/reseat.js";
import { appSeatLabel } from "./appResumePlan.js";
import type { FleetRefusal } from "./refusals.js";
import type { FleetResumeTarget } from "./resumePlan.js";
import type { SeatPriority } from "./types.js";

/** Every seat, or the one a name picked. */
type FleetResumeSelection = { readonly kind: "all" } | { readonly kind: "seat"; readonly name: string };

/** One seat's stable identity: what a one-seat pass re-finds under its lock, never the name it was asked by. */
export type FleetResumeSeatKey =
  /** The chair by the session it holds — the pin's, or the app chair's — so a pin that moves is not followed. */
  | { readonly kind: "supervisor"; readonly sessionId: string }
  | { readonly kind: "cmux"; readonly workspaceId: string; readonly workspaceRef: string }
  | { readonly kind: "app"; readonly sessionId: string; readonly slug: string };

/** The console, recovery's first step: already serving, or `docs-site.sh --serve` would be run, or it cannot be. */
export type FleetResumeConsoleForecast =
  | { readonly kind: "serving"; readonly port: number }
  | { readonly kind: "would-start" }
  | { readonly kind: "refuse"; readonly detail: string };

/** Who would be asked to find a crash loop's cause. */
type FleetResumeInvestigation = "ask-supervisor" | "no-supervisor" | "one-seat";

/** What the pass would do with one seat, read off its state at the preview's instant. */
export type FleetResumePreviewAction =
  | { readonly kind: "standing"; readonly caughtUp: boolean }
  | {
      readonly kind: "relaunch-walled";
      readonly wall: ReseatWall | undefined;
      readonly sessionId: string;
      readonly model: string;
    }
  | { readonly kind: "resume-cold"; readonly sessionId: string; readonly model: string }
  | { readonly kind: "resume-app"; readonly lifecycle: string; readonly argv: readonly string[] }
  | { readonly kind: "leave-app"; readonly lifecycle: string }
  | {
      readonly kind: "hold";
      readonly refusal: FleetRefusal;
      /** Present for a crash loop: who would be asked to find its cause. */
      readonly investigation: FleetResumeInvestigation | undefined;
    }
  | { readonly kind: "refuse"; readonly refusal: FleetRefusal };

/** One seat the pass would reach, with every name that selects it. */
export interface FleetResumePreviewSeat {
  readonly key: FleetResumeSeatKey;
  /** How the pass's own lines name it: `supervisor`, a `workspace:N` ref, or `app:<id>`. */
  readonly label: string;
  /** Every name `fleet resume <seat>` accepts for it, exact and case-sensitive. */
  readonly selectors: readonly string[];
  readonly priority: SeatPriority | "chair";
  readonly title: string;
  readonly action: FleetResumePreviewAction;
}

/** A bare shell the pass would not type into, named to the standing supervisor instead. */
export interface FleetResumeBareShell {
  readonly workspaceRef: string;
  readonly why: string;
}

/** The whole forecast, in the order the real pass would take it. */
export interface FleetResumePreview {
  readonly schemaVersion: 1;
  readonly readAtIso: string;
  readonly selection: FleetResumeSelection;
  /** `undefined` in a one-seat preview: a one-seat pass never touches the console. */
  readonly console: FleetResumeConsoleForecast | undefined;
  /** Refusals of the whole pass the real one would record — no pin, a Codex pin, an unreadable ledger. */
  readonly passRefusals: readonly FleetRefusal[];
  readonly chair: FleetResumePreviewSeat | undefined;
  /** In `orderResumeTargets` order: the order the real pass reaches them. */
  readonly workers: readonly FleetResumePreviewSeat[];
  readonly bareShells: readonly FleetResumeBareShell[];
  /** Whether a supervisor stands at the preview's instant to be told about the bare shells and any loop. */
  readonly chairStands: boolean;
  /** The lines the real pass prints about tabs and rows it passes over, in the order it would print them. */
  readonly notes: readonly string[];
  readonly limitations: readonly string[];
}

/** What a preview cannot know, printed with every one rather than left to be discovered. */
export const PREVIEW_LIMITATIONS: readonly string[] = [
  "read without the fleet lock or any seat's reseat lock, and nothing was stopped, typed, spawned or journalled",
  "the real pass reads each seat again under its lock, so a wall, a tab, an app seat or the chair can change first",
  "no credential was routed: a plan's sign-in and usage are judged only when the real pass routes each seat",
  "a cold chair was judged on one read, where the real pass gives a reopened tab time to come up as a bare shell",
  "a relaunch that fails after its stop holds every later worker, which no preview can know before it happens",
];

/**
 * The selectors and label of one worker target, as the preview and the one-seat pass both name it.
 *
 * @param target a cmux or app worker from the pass's own target list
 * @returns its stable key, its label and every name that selects it
 */
export function workerIdentity({ target }: { target: FleetResumeTarget }): {
  readonly key: FleetResumeSeatKey;
  readonly label: string;
  readonly selectors: readonly string[];
} {
  if (target.kind === "app") {
    return {
      key: { kind: "app", sessionId: target.sessionId, slug: target.slug },
      label: appSeatLabel({ target }),
      selectors: [target.slug],
    };
  }
  const ref = target.workspace.workspaceRef;
  return {
    key: { kind: "cmux", workspaceId: target.workspace.workspaceId, workspaceRef: ref },
    label: ref,
    selectors: target.title === ref ? [ref] : [target.title, ref],
  };
}

/** How one selectable seat is listed when a name matched nothing or more than one. */
function seatListing({ seat }: { seat: FleetResumePreviewSeat }): string {
  return `${seat.selectors.join(" or ")} (${seat.label})`;
}

/** What a name resolves to. */
export type FleetResumeSeatChoice =
  | { readonly kind: "selected"; readonly seat: FleetResumePreviewSeat }
  | { readonly kind: "not-found"; readonly available: readonly string[] }
  | { readonly kind: "ambiguous"; readonly matches: readonly string[] };

/**
 * The one seat a name picks, from the chair and the workers in the pass's own order.
 *
 * @param preview the whole-fleet preview, read before any narrowing
 * @param name the name `fleet resume <seat>` was given
 * @returns the seat, or every seat that could have been named, or every seat the name matched when more than one did
 */
export function chooseResumeSeat({
  preview,
  name,
}: {
  preview: FleetResumePreview;
  name: string;
}): FleetResumeSeatChoice {
  const seats = preview.chair === undefined ? preview.workers : [preview.chair, ...preview.workers];
  const matches = seats.filter((seat) => seat.selectors.includes(name));
  if (matches.length === 1) {
    return { kind: "selected", seat: matches[0]! };
  }
  if (matches.length > 1) {
    return { kind: "ambiguous", matches: matches.map((seat) => seatListing({ seat })) };
  }
  return { kind: "not-found", available: seats.map((seat) => seatListing({ seat })) };
}

/**
 * The preview of a one-seat pass: that seat alone — no console, no other seat, no bare shell named, and a loop's
 * investigation asked of nobody, since asking the chair would reach a second seat.
 *
 * @param preview the whole-fleet preview
 * @param seat the seat {@link chooseResumeSeat} picked
 * @param name the name it was picked by
 * @returns the narrowed preview
 */
export function narrowPreview({
  preview,
  seat,
  name,
}: {
  preview: FleetResumePreview;
  seat: FleetResumePreviewSeat;
  name: string;
}): FleetResumePreview {
  const loopHold = seat.action.kind === "hold" && seat.action.investigation !== undefined;
  const action: FleetResumePreviewAction = loopHold ? { ...seat.action, investigation: "one-seat" } : seat.action;
  const narrowed = { ...seat, action };
  const isChair = seat.key.kind === "supervisor";
  return {
    ...preview,
    bareShells: [],
    chair: isChair ? narrowed : undefined,
    console: undefined,
    notes: [],
    passRefusals: [],
    selection: { kind: "seat", name },
    workers: isChair ? [] : [narrowed],
  };
}

/** A wall in a few words. */
function wallText({ wall }: { wall: ReseatWall | undefined }): string {
  if (wall === undefined) {
    return "a live session, no wall";
  }
  switch (wall.kind) {
    case "logged-out":
      return "signed out";
    case "limit-retrying":
      return `usage limit: ${wall.banner}`;
    case "subscription-refused":
      return "Claude Code refuses its plan's subscription";
    case "off-plan":
      return `booted off-plan: ${wall.why}`;
    default: {
      const exhaustive: never = wall;
      return exhaustive;
    }
  }
}

/** Who a loop's investigation would go to, as the hold's tail; nothing for a hold that is no loop. */
function investigationText({ investigation }: { investigation: FleetResumeInvestigation | undefined }): string {
  if (investigation === undefined) {
    return "";
  }
  if (investigation === "ask-supervisor") {
    return "; the standing supervisor would be asked to find the cause";
  }
  if (investigation === "no-supervisor") {
    return "; no supervisor stands to investigate this loop";
  }
  return "; a one-seat pass asks no supervisor to investigate";
}

/** One action as the words after a seat's label; `chair` adds the catch-up ask a relaunched supervisor gets. */
function previewActionText({ action, chair }: { action: FleetResumePreviewAction; chair: boolean }): string {
  const thenAsk = chair ? " — then, once it stands in its tab, asked to catch up and waited on after the workers" : "";
  switch (action.kind) {
    case "standing":
      return action.caughtUp
        ? "stands and is already caught up — not asked again"
        : "stands — would be asked to catch up, and waited on after the workers";
    case "relaunch-walled":
      return `would relaunch through its wall (${wallText({ wall: action.wall })}) on session ${action.sessionId}, model ${action.model}${thenAsk}`;
    case "resume-cold":
      return `would resume cold on session ${action.sessionId}, model ${action.model}${thenAsk}`;
    case "resume-app":
      return `is ${action.lifecycle} in the desktop app — would be resumed by: slopweaver ${action.argv.join(" ")}`;
    case "leave-app":
      return `is ${action.lifecycle} in the desktop app — would be left alone`;
    case "hold":
      return `would hold ${action.refusal.code} — ${action.refusal.message}${investigationText({ investigation: action.investigation })}`;
    case "refuse":
      return `would refuse ${action.refusal.code} — ${action.refusal.message}`;
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

/** The console's forecast as its line. */
function consoleLine({ forecast }: { forecast: FleetResumeConsoleForecast }): string {
  if (forecast.kind === "serving") {
    return `console\talready serving on :${String(forecast.port)}`;
  }
  if (forecast.kind === "would-start") {
    return "console\twould start with docs-site.sh --serve";
  }
  return `console\twould refuse CONSOLE_FAILED — ${forecast.detail}`;
}

/**
 * The preview as the lines a terminal shows, in the order the real pass would act: the console, the pass's own
 * refusals, the chair, each worker, the bare shells it would name, the notes, and what the preview cannot know.
 *
 * @param preview the preview to render
 * @returns one line per step
 */
export function renderResumePreview({ preview }: { preview: FleetResumePreview }): readonly string[] {
  const lines = [`preview\tread at ${preview.readAtIso}; nothing was acted on and no journal line was written`];
  if (preview.console !== undefined) {
    lines.push(consoleLine({ forecast: preview.console }));
  }
  for (const refusal of preview.passRefusals) {
    lines.push(`fleet\twould refuse ${refusal.code} — ${refusal.message}`);
  }
  if (preview.chair !== undefined) {
    lines.push(`${preview.chair.label}\t${previewActionText({ action: preview.chair.action, chair: true })}`);
  }
  for (const seat of preview.workers) {
    const action = previewActionText({ action: seat.action, chair: false });
    lines.push(`${seat.label}\t${seat.priority} ${seat.title} — ${action}`);
  }
  const told = preview.chairStands
    ? "would be named to the standing supervisor"
    : "would be named on this output only: no supervisor stands to be told";
  for (const shell of preview.bareShells) {
    lines.push(`${shell.workspaceRef}\tbare shell, not typed into — ${shell.why}; ${told}`);
  }
  lines.push(...preview.notes);
  for (const limitation of preview.limitations) {
    lines.push(`limit\t${limitation}`);
  }
  return lines;
}
