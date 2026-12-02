/**
 * Which seats the desktop app hosts that `fleet resume` may bring back, and what it does with each — apart from doing
 * it. The effects are `../cli/commands/fleet/resumeApp.ts`.
 *
 * ## A target only from a row the spawn would continue
 *
 * An app seat is resumed through `cmux spawn <slug> --harness app`, which continues exactly the session the slug's
 * newest OPEN app row keyed by that slug records (`../sessions/sessionRow.ts`'s `openAppSessionForSlug`). So a target
 * is taken from that same reader, never from any open row that happens to name the slug: the session the app is
 * asked about is the one the spawn would resume, and a slug whose newest row records no id is passed over by name.
 * Each needs a LIVE board doc as well — a row whose doc is archived, missing or unreadable is work recovery cannot
 * show is still wanted, so it is passed over, never spawned.
 *
 * ## The chair only on an exact match
 *
 * An app chair is resumed only when the STRICT pin's app arm names a session, exactly one open ledger row carries
 * that id, that row is an app row whose slug's newest open app row is that very session, and its doc declares
 * `role: supervisor`. A cmux pin, a Codex pin, a missing pin and an unreadable one are never an app chair, whatever
 * app rows the ledger holds; nothing here reads which harness a fresh spawn would default to.
 *
 * ## Only a session the app no longer runs is resumed
 *
 * `starting`, `idle` and `running` are the seat itself, left alone. `failed` and `absent` are resumed. An app that
 * would not answer is no reading at all, so the seat is held exactly as it stood.
 *
 * Pure: the folded ledger, the pin and a doc lookup in, decisions out.
 */
import { err, ok, type Result } from "#lib/result.js";

import { namedTiers, spawnModelRefusal } from "../cmux/modelPin.js";
import type { CmuxDriver } from "../cmux/pickupCommand.js";
import type { AppLifecycle } from "../sessionHarness/appLifecycle.js";
import type { SessionItem } from "../sessions/session.js";
import { openAppSessionForSlug } from "../sessions/sessionRow.js";
import { appHeldPin } from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { appPinLabel } from "../supervisor/appPin.js";
import type { FleetRefusal } from "./refusals.js";
import type { FleetAppResumeTarget } from "./resumePlan.js";
import type { SeatPriority } from "./types.js";

/** The harness name an app-hosted session's ledger row records. */
const APP_HARNESS = "app";

/** What looking one slug's handover doc up found. Only a live doc makes a seat a recovery target. */
export type AppResumeDocRead =
  | { readonly kind: "doc"; readonly supervisor: boolean; readonly priority: SeatPriority }
  | { readonly kind: "none" }
  | { readonly kind: "unreadable"; readonly why: string };

/** Look one slug's handover doc up. */
export type AppResumeDocLookup = (options: { readonly slug: string }) => AppResumeDocRead;

/** An open app row the pass will not resume, and why — printed, so no open app seat is passed over silently. */
interface AppSeatPassedOver {
  readonly slug: string;
  readonly why: string;
}

/** The app workers one pass recovers, and every open app row it passed over. */
export interface AppWorkerPlan {
  readonly targets: readonly FleetAppResumeTarget[];
  readonly passedOver: readonly AppSeatPassedOver[];
}

/**
 * The label an app seat is printed and refused by: the app's own handle, `app:<id>`.
 *
 * @param target the app seat
 * @returns the label
 */
export function appSeatLabel({ target }: { target: Pick<FleetAppResumeTarget, "sessionId"> }): string {
  return appPinLabel({ appSessionId: target.sessionId });
}

/** The model a row's spawn pinned, or `undefined` when it pinned none or nothing recorded it. */
function pinnedModel({ row }: { row: SessionItem | undefined }): string | undefined {
  if (row?.bootModel?.kind !== "pinned") {
    return undefined;
  }
  return row.bootModel.model;
}

/** The open app row that records one session under one slug — the row `cmux spawn` would continue. */
function continuedRow({
  rows,
  slug,
  sessionId,
}: {
  rows: readonly SessionItem[];
  slug: string;
  sessionId: string;
}): SessionItem | undefined {
  return rows.find(
    (row) => row.status === "open" && row.harness === APP_HARNESS && row.slug === slug && row.sessionId === sessionId,
  );
}

/** Each slug an open app row names, once, in ledger order. */
function openAppSlugs({ rows }: { rows: readonly SessionItem[] }): readonly string[] {
  const slugs = new Set<string>();
  for (const row of rows) {
    if (row.status === "open" && row.harness === APP_HARNESS && row.slug != null) {
      slugs.add(row.slug);
    }
  }
  return [...slugs];
}

/**
 * The app workers a pass recovers: one per slug an open app row names, on the session the spawn would continue, with
 * its live doc's priority. A slug whose doc declares `role: supervisor` is never a worker: only the pinned chair is
 * resumed on such a doc ({@link appChairDecision}).
 *
 * @param rows the folded session ledger, newest first
 * @param docOf the board lookup
 * @returns the targets, and every open app row passed over with why
 */
export function appWorkerTargets({
  rows,
  docOf,
}: {
  rows: readonly SessionItem[];
  docOf: AppResumeDocLookup;
}): AppWorkerPlan {
  const targets: FleetAppResumeTarget[] = [];
  const passedOver: AppSeatPassedOver[] = [];
  for (const slug of openAppSlugs({ rows })) {
    const sessionId = openAppSessionForSlug({ items: rows, slug });
    if (sessionId === undefined) {
      passedOver.push({
        slug,
        why: "no open app row keyed by its slug records a session id, so `cmux spawn` has no session to continue",
      });
      continue;
    }
    const doc = docOf({ slug });
    if (doc.kind === "none") {
      passedOver.push({ slug, why: "its board doc is archived or gone, so nothing shows the work is still wanted" });
      continue;
    }
    if (doc.kind === "unreadable") {
      passedOver.push({ slug, why: `its board doc would not read (${doc.why})` });
      continue;
    }
    if (doc.supervisor) {
      continue;
    }
    targets.push({
      kind: "app",
      model: pinnedModel({ row: continuedRow({ rows, sessionId, slug }) }),
      priority: doc.priority,
      role: "worker",
      sessionId,
      slug,
      title: slug,
    });
  }
  return { passedOver, targets };
}

/** What the pass does about the supervisor pin's app arm. */
export type AppChairDecision =
  /** The pin is absent, unreadable, or names a cmux tab or a Codex thread: no app chair, and the cmux half as ever. */
  | { readonly kind: "not-app" }
  /** The pin names an app session no single open app row under a supervisor doc carries: left alone, refused. */
  | { readonly kind: "unmatched"; readonly refusal: FleetRefusal }
  | { readonly kind: "target"; readonly target: FleetAppResumeTarget };

/**
 * Whether the pin names an app chair the pass may resume, and on which row.
 *
 * @param pin the pin file, read strictly
 * @param rows the folded session ledger, newest first
 * @param docOf the board lookup
 * @returns not an app chair; an app chair no row matches exactly; or the chair's target
 */
export function appChairDecision({
  pin,
  rows,
  docOf,
}: {
  pin: SupervisorPinDisposition;
  rows: readonly SessionItem[];
  docOf: AppResumeDocLookup;
}): AppChairDecision {
  if (pin.kind !== "pin") {
    return { kind: "not-app" };
  }
  const app = appHeldPin({ pin: pin.record });
  if (app === undefined) {
    return { kind: "not-app" };
  }
  const sessionId = app.appSessionId;
  const label = appPinLabel({ appSessionId: sessionId });
  const unmatched = ({ why }: { why: string }): AppChairDecision => ({
    kind: "unmatched",
    refusal: {
      code: "APP_CHAIR_UNMATCHED",
      message: `the supervisor pin names ${label}, and ${why}, so it was left alone`,
    },
  });
  const found = pinnedChairRow({ rows, sessionId });
  if ("why" in found) {
    return unmatched({ why: found.why });
  }
  const { row, slug } = found;
  const doc = docOf({ slug });
  if (doc.kind === "none") {
    return unmatched({ why: `its doc ${slug} is archived or gone` });
  }
  if (doc.kind === "unreadable") {
    return unmatched({ why: `its doc ${slug} would not read (${doc.why})` });
  }
  if (!doc.supervisor) {
    return unmatched({ why: `its doc ${slug} does not declare \`role: supervisor\`` });
  }
  return {
    kind: "target",
    target: {
      kind: "app",
      model: pinnedModel({ row }),
      priority: doc.priority,
      role: "supervisor",
      sessionId,
      slug,
      title: slug,
    },
  };
}

/**
 * The one open app row an app pin's session resumes on, with its doc's slug — or why no such single row stands.
 *
 * @param rows the folded session ledger, newest first
 * @param sessionId the app session the pin names
 * @returns the row and its slug, or why the pin matches none
 */
function pinnedChairRow({
  rows,
  sessionId,
}: {
  rows: readonly SessionItem[];
  sessionId: string;
}): { readonly row: SessionItem; readonly slug: string } | { readonly why: string } {
  const open = rows.filter(
    (row) => row.status === "open" && (row.sessionId === sessionId || row.workspaceId === sessionId),
  );
  const row = open[0];
  if (row === undefined || open.length > 1) {
    return { why: `${String(open.length)} open ledger rows carry its id` };
  }
  if (row.harness !== APP_HARNESS) {
    return { why: "the one open ledger row carrying its id was not recorded by the app" };
  }
  if (row.slug == null) {
    return { why: "its open ledger row names no handover doc" };
  }
  if (openAppSessionForSlug({ items: rows, slug: row.slug }) !== sessionId) {
    return {
      why: `${row.slug}'s newest open app row records another session, which is the one \`cmux spawn\` would continue`,
    };
  }
  return { row, slug: row.slug };
}

/** The app half of one pass, planned off one strict ledger read: nothing at all when that read failed. */
export type AppResumePlan =
  | { readonly kind: "unreadable"; readonly refusal: FleetRefusal }
  | { readonly kind: "planned"; readonly chair: AppChairDecision; readonly workers: AppWorkerPlan };

/**
 * Plan the app half. A ledger that exists and will not read is never read as one that records no app seat: no app
 * seat is looked at, spawned or refused one by one, and the pass says so once.
 *
 * @param ledger the folded session ledger, or why it would not read
 * @param pin the pin file, read strictly
 * @param docOf the board lookup
 * @returns the chair's decision and the workers, or the one refusal that touched nothing
 */
export function planAppResume({
  ledger,
  pin,
  docOf,
}: {
  ledger: Result<readonly SessionItem[]>;
  pin: SupervisorPinDisposition;
  docOf: AppResumeDocLookup;
}): AppResumePlan {
  if (ledger.isErr()) {
    return {
      kind: "unreadable",
      refusal: {
        code: "APP_SEAT_UNREADABLE",
        message: `${ledger.error.join("; ")}, so no seat the desktop app hosts was looked at`,
      },
    };
  }
  const rows = ledger.value;
  return { chair: appChairDecision({ docOf, pin, rows }), kind: "planned", workers: appWorkerTargets({ docOf, rows }) };
}

/** What the pass does with one app seat, given what the app said about it. */
export type AppSeatAction =
  | { readonly kind: "leave"; readonly lifecycle: "starting" | "idle" | "running" }
  | { readonly kind: "resume"; readonly lifecycle: "failed" | "absent" }
  | { readonly kind: "hold"; readonly why: string };

/**
 * Leave a live seat, resume one the app no longer runs, hold one the app would not answer for.
 *
 * @param look what asking the app for the session's lifecycle returned
 * @returns the action
 */
export function appSeatAction({ look }: { look: Result<AppLifecycle, { readonly message: string }> }): AppSeatAction {
  if (look.isErr()) {
    return { kind: "hold", why: look.error.message };
  }
  const lifecycle = look.value;
  if (lifecycle === "failed" || lifecycle === "absent") {
    return { kind: "resume", lifecycle };
  }
  return { kind: "leave", lifecycle };
}

/**
 * The host a row's pinned model boots on: a Claude tier on Claude, anything else on Codex, whose seats record the
 * repository's Codex pin (`../sessionHarness/spawnedEvent.ts`'s `bootModelForLaunch`). Named on the argv, never left
 * to the register's default, so a resumed session never changes vendor under it.
 */
function driverOfModel({ model }: { model: string }): CmuxDriver {
  const driver: CmuxDriver = namedTiers({ text: model }).length === 0 ? "codex" : "claude";
  return driver;
}

/**
 * The `cmux spawn` that resumes one app seat on the model and host its row records, or why it must not run — judged
 * by the SAME model gate the spawn applies, so a refusal is recorded with its own code, and Fable's override button,
 * rather than as a spawn that exited 1. A row that pinned no model is never given one: recovery does not guess a
 * seat's model.
 *
 * @param target the app seat
 * @param home the state home the pass runs under
 * @param env the pass's environment, which the spawn inherits, for the Fable override
 * @returns the spawn's argv, or the refusal
 */
export function appResumeSpawnArgv({
  target,
  home,
  env,
}: {
  target: FleetAppResumeTarget;
  home: string;
  env: Readonly<Record<string, string | undefined>>;
}): Result<readonly string[], FleetRefusal> {
  const label = appSeatLabel({ target });
  if (target.model === undefined) {
    return err({
      code: "NO_MODEL",
      message: `${label} (${target.slug}): its ledger row records no pinned model, and recovery never guesses one`,
    });
  }
  const refused = spawnModelRefusal({ env, model: target.model, slug: target.slug });
  if (refused !== undefined) {
    return err({ code: "MODEL_REFUSED", message: `${label} (${target.slug}): ${refused}` });
  }
  const driver = driverOfModel({ model: target.model });
  return ok(appResumeArgv({ driver, home, model: target.model, slug: target.slug }));
}

/**
 * The `cmux spawn` that resumes one app seat. `--harness app` is ALWAYS named: the spawn's own default is not this
 * pass's to rely on, and an app seat resumed onto cmux would be a second seat beside the one the ledger records.
 *
 * @param home the state home the pass runs under
 * @param slug the seat's handover slug
 * @param model the model its row pinned
 * @param driver the host that model boots on
 * @returns the spawn's argv, after the launcher
 */
export function appResumeArgv({
  home,
  slug,
  model,
  driver,
}: {
  home: string;
  slug: string;
  model: string;
  driver: CmuxDriver;
}): readonly string[] {
  return ["cmux", "spawn", slug, "--driver", driver, "--model", model, "--home", home, "--harness", "app"];
}
