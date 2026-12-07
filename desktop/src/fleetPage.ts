/**
 * The sessions page and its floating note, as self-contained HTML. Pure.
 *
 * The page is the ONE panel the shell shows for the fleet: a capacity line, every seat as a coloured dot with its
 * band and the row it runs, the reason in plain words with at most one button for it, and the Recovery check's
 * line with the page's one Recovery button of its own. There is no priority control and no reseat button —
 * recovery is the shell's, and a seat's priority is its board row's. The producer's own text sits under a fold and
 * is never the headline.
 *
 * Both documents carry no script and a policy that allows none. Each button is a link on the `slopweaver-fleet:`
 * scheme, which the main process intercepts: the reason's acts only when it names the hand step standing at that
 * moment (`fleetLinkOf`), and Recovery's is drawn only while no check runs and starts nothing while one does. Every
 * value drawn is escaped.
 */
import { clockTime } from "./fleetAutomation";
import { RESUME_COMMAND } from "./fleetAutomationLaunch";
import { fleetCapacityText } from "./fleetCapacity";
import type { FleetHealth, FleetReason, FleetSeat } from "./fleetHealth";
import { type FleetRecoveryState, fleetRecoveryPresentation } from "./fleetRecoveryCheck";

/** The scheme the page's buttons and the note's two links navigate to. */
export const FLEET_SCHEME = "slopweaver-fleet:";

/** The Recovery button's link: one fixed address, carrying nothing a stale page could get wrong. */
const RECOVER_URL = `${FLEET_SCHEME}//recover`;

/** What a link on the page asks for. */
export type FleetLink =
  | { readonly kind: "act"; readonly stepId: string }
  | { readonly kind: "dismiss"; readonly stepId: string }
  | { readonly kind: "recover" };

/**
 * Escape text for HTML content and double-quoted attributes.
 *
 * @param text the raw text
 * @returns it, safe to place in either
 */
export function escapeHtml({ text }: { text: string }): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * The link a page navigation names, when it is one of ours.
 *
 * @param url the URL the page tried to open
 * @returns the link, or `undefined` for anything else
 */
export function fleetLinkOf({ url }: { url: string }): FleetLink | undefined {
  if (!url.startsWith(FLEET_SCHEME)) {
    return undefined;
  }
  if (url === RECOVER_URL) {
    return { kind: "recover" };
  }
  const match = /^slopweaver-fleet:\/\/(act|dismiss)\/([^/?#]{1,200})$/u.exec(url);
  if (match === null) {
    return undefined;
  }
  const stepId = decodeURIComponent(match[2]!);
  return match[1] === "act" ? { kind: "act", stepId } : { kind: "dismiss", stepId };
}

/**
 * The href for one hand-step link.
 *
 * @returns the `slopweaver-fleet://…` URL
 */
function hrefOf({ link }: { link: Extract<FleetLink, { readonly stepId: string }> }): string {
  return `${FLEET_SCHEME}//${link.kind}/${encodeURIComponent(link.stepId)}`;
}

/**
 * A `data:` URL for one document.
 *
 * @param html the whole document
 * @returns the URL a window loads
 */
export function dataUrl({ html }: { html: string }): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

const STYLE = `
:root{color-scheme:dark}
body{margin:0;background:#0f1115;color:#e7e9ee;font:14px/1.45 -apple-system,system-ui,sans-serif}
main{padding:20px 24px;max-width:960px}
h1{font-size:20px;margin:0 0 4px}
.sub{opacity:.75;margin:0 0 14px}
.capacity{font-size:13px;opacity:.85;margin:0 0 16px;font-variant-numeric:tabular-nums}
.act{display:inline-block;margin:4px 0 14px;padding:7px 16px;border-radius:8px;background:#3b82f6;color:#fff;text-decoration:none;font-weight:600}
details{margin:0 0 16px;opacity:.85}
summary{cursor:pointer;font-size:12px;opacity:.75}
pre{white-space:pre-wrap;font:12px/1.4 ui-monospace,Menlo,monospace;background:#171a21;padding:8px 10px;border-radius:6px}
ul{list-style:none;margin:0;padding:0}
li{display:grid;grid-template-columns:14px 74px 1fr;gap:8px;align-items:baseline;padding:6px 0;border-top:1px solid #1d2129}
.dot{width:10px;height:10px;border-radius:50%;display:inline-block;transform:translateY(1px)}
.red{background:#ef4444}.yellow{background:#eab308}.green{background:#22c55e}
.flash{animation:flash 1s steps(2,start) infinite}
@keyframes flash{to{visibility:hidden}}
.band{font:12px ui-monospace,Menlo,monospace;opacity:.8}
.title{font-weight:500}
.detail{display:block;font-size:12px;opacity:.7}
.empty{opacity:.45}
.why li{display:list-item;list-style:disc inside;padding:2px 0;border:0;font-size:12px}
.fold-open,.fold-close{display:inline-block;margin:0 0 8px;color:inherit;font-size:12px;opacity:.75}
.fold,.fold-close{display:none}
#why:target .fold{display:block}
#why:target .fold-close{display:inline}
#why:target .fold-open{display:none}
`;

/**
 * The fragment the note's fold is open under. The fold is CSS `:target`, not a native `<details>`, because a native
 * fold's open state lives only in the document and a changed reading loads a new one; a fragment lives in the URL,
 * which the shell reads back with no script and carries onto the next load.
 */
const NOTE_FOLD_FRAGMENT = "#why";

/**
 * Whether the note at a URL has its "Why it reads this way" fold open. Electron answers an empty address while a
 * window's first load has not committed, and after a load that failed; no document is showing then, so no fold is
 * open, and reading one never throws inside the shell's draw.
 *
 * @param url the address the note window is showing now, fragment included
 * @returns true when its fragment is the fold's; false for an address that does not parse
 */
export function noteFoldOpen({ url }: { readonly url: string }): boolean {
  if (!URL.canParse(url)) {
    return false;
  }
  return new URL(url).hash === NOTE_FOLD_FRAGMENT;
}

/**
 * The address to load a note at, so a fold the owner had open stays open across a changed reading.
 *
 * @param url the note's fragment-free `data:` URL, as `fleetNoteUrl` draws it
 * @param foldOpen whether the note being replaced had its fold open
 * @returns the URL, on the fold's fragment when it was open
 */
export function noteLoadUrl({ url, foldOpen }: { readonly url: string; readonly foldOpen: boolean }): string {
  if (foldOpen) {
    return `${url}${NOTE_FOLD_FRAGMENT}`;
  }
  return url;
}

/**
 * Whether a navigation only moves to a fragment of the document already showing — the fold's own two links — so the
 * guard lets it through rather than refusing it as a page change. A move needs a `#` on its target: without one the
 * same address is a fresh load.
 *
 * @param from the address the window shows now
 * @param to the address it is moving to
 * @returns true for a same-document fragment move
 */
export function sameDocumentMove({ from, to }: { readonly from: string; readonly to: string }): boolean {
  const hashAt = to.indexOf("#");
  if (hashAt === -1) {
    return false;
  }
  const fromHashAt = from.indexOf("#");
  const fromDocument = fromHashAt === -1 ? from : from.slice(0, fromHashAt);
  return to.slice(0, hashAt) === fromDocument;
}

/**
 * One script-free document around a body, in the shell's own style — the sessions page and both floating notes.
 *
 * @param title the document's title
 * @param body HTML already escaped by the caller
 * @returns the whole document, under a policy that allows no script
 */
export function documentOf({ title, body }: { title: string; body: string }): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escapeHtml({ text: title })}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

/** What a seat is called on the page when its row names nothing better. */
function roleLabel({ seat }: { seat: FleetSeat }): string {
  switch (seat.role) {
    case "supervisor":
      return "supervisor";
    case "loop":
      return "service";
    case "keep-alive":
      return "service";
    case "worker":
      return seat.priority;
    case "empty":
      return "free";
    default: {
      const unreachable: never = seat.role;
      return unreachable;
    }
  }
}

/**
 * An instant as the owner reads it: a clock time on the reading's own day, else the weekday too, so a sign from yesterday
 * never reads as one from this afternoon. Never an age, so an unchanged reading draws an identical document.
 */
function whenOf({ iso, nowIso, timeZone }: { iso: string; nowIso: string; timeZone: string | undefined }): string {
  const day = new Intl.DateTimeFormat("en-CA", timeZone === undefined ? {} : { timeZone });
  const time = clockTime({ ms: Date.parse(iso), timeZone });
  if (day.format(Date.parse(iso)) === day.format(Date.parse(nowIso))) {
    return time;
  }
  const weekday = new Intl.DateTimeFormat("en-AU", {
    weekday: "long",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(Date.parse(iso));
  return `${weekday} ${time}`;
}

/**
 * The supervisor's last sign of working, in one sentence, or that none has been seen — the success signal whose
 * absence is what reads it down.
 *
 * @param seat the supervisor's seat
 * @param nowIso the reading's instant, which decides whether a day is named
 * @param timeZone the zone the time is read in; the machine's own when undefined
 * @returns the sentence
 */
export function signalLine({
  seat,
  nowIso,
  timeZone,
}: {
  seat: FleetSeat;
  nowIso: string;
  timeZone: string | undefined;
}): string {
  if (seat.lastSignal === undefined) {
    return "No sign it was working has been seen: it has not said it is caught up or closed a sweep.";
  }
  const at = whenOf({ iso: seat.lastSignal.atIso, nowIso, timeZone });
  if (seat.lastSignal.kind === "reoriented") {
    return `Last sign it was working: it said it was caught up at ${at}.`;
  }
  return `Last sign it was working: it closed a sweep at ${at}.`;
}

/** One seat as a row; the supervisor's also names its last sign of working. */
function seatRow({
  seat,
  nowIso,
  timeZone,
}: {
  seat: FleetSeat;
  nowIso: string;
  timeZone: string | undefined;
}): string {
  const dot = `<span class="dot ${seat.colour}${seat.flashing ? " flash" : ""}" title="${seat.colour}"></span>`;
  const band = `<span class="band">${escapeHtml({ text: roleLabel({ seat }) })}</span>`;
  const signal =
    seat.role === "supervisor"
      ? `<span class="detail">${escapeHtml({ text: signalLine({ nowIso, seat, timeZone }) })}</span>`
      : "";
  const what = `<span><span class="title">${escapeHtml({ text: seat.rowTitle })}</span><span class="detail">${escapeHtml({ text: seat.detail })}</span>${signal}</span>`;
  return `<li${seat.role === "empty" ? ' class="empty"' : ""}>${dot}${band}${what}</li>`;
}

/**
 * Why the note reads the way it does, one line each, for its fold: every red seat's own words, the supervisor's last
 * sign of working and since when one has been expected, the console when it is not serving, and what recovery did.
 * The note says what is wrong; this is what it was read off, so the owner can judge whether the reading is right.
 *
 * @param health the reading the note is drawn from
 * @param timeZone the zone times are read in; the machine's own when undefined
 * @returns the lines, in that order
 */
export function noteWhy({
  health,
  timeZone,
}: {
  health: FleetHealth;
  timeZone: string | undefined;
}): readonly string[] {
  const nowIso = health.observedAtIso;
  const lines = health.seats
    .filter((seat) => seat.colour === "red" && !seat.held && seat.role !== "empty")
    .map((seat) => `${seat.rowTitle}: ${seat.detail}`);
  const chair = health.seats.find((seat) => seat.role === "supervisor");
  if (chair !== undefined && chair.colour !== "green") {
    lines.push(signalLine({ nowIso, seat: chair, timeZone }));
    if (chair.signalExpectedSinceIso !== undefined) {
      lines.push(
        `A sign has been expected since ${whenOf({ iso: chair.signalExpectedSinceIso, nowIso, timeZone })}, when it started or took the seat.`,
      );
    }
  }
  if (health.console === "down") {
    lines.push("The console is not answering.");
  } else if (health.console === "unmeasured") {
    lines.push("The console could not be checked.");
  }
  const step = health.reason.handStep;
  if (step?.recoveryDetail !== undefined) {
    lines.push(step.recoveryDetail);
  } else {
    lines.push(health.reason.detail);
  }
  return lines;
}

/** The reason block: headline, detail, the one button, and the fold. */
function reasonBlock({ reason, unmapped }: { reason: FleetReason; unmapped: readonly string[] }): string {
  const parts = [
    `<h1>${escapeHtml({ text: reason.headline })}</h1>`,
    `<p class="sub">${escapeHtml({ text: reason.detail })}</p>`,
  ];
  const step = reason.handStep;
  if (step !== undefined) {
    parts.push(
      `<a class="act" href="${escapeHtml({ text: hrefOf({ link: { kind: "act", stepId: step.id } }) })}">${escapeHtml({ text: step.label })}</a>`,
    );
  }
  const folded = [...(reason.raw === undefined ? [] : [reason.raw]), ...unmapped];
  if (folded.length > 0) {
    parts.push(
      `<details><summary>The original text</summary><pre>${escapeHtml({ text: folded.join("\n\n") })}</pre></details>`,
    );
  }
  return parts.join("");
}

/**
 * The Recovery check's block: its headline, a line per vendor, and the page's own Recovery button, which is absent
 * while a check runs, the way the menu's item is disabled.
 *
 * @param recovery where the check stands
 * @returns the block's HTML
 */
function recoveryBlock({ recovery }: { recovery: FleetRecoveryState }): string {
  const shown = fleetRecoveryPresentation({ state: recovery });
  const lines = shown.lines.map((line) => `<li>${escapeHtml({ text: line })}</li>`).join("");
  const button = shown.canRun ? `<a class="act" href="${escapeHtml({ text: RECOVER_URL })}">Recovery</a>` : "";
  return [
    `<p class="title">${escapeHtml({ text: shown.headline })}</p>`,
    lines.length > 0 ? `<ul class="why">${lines}</ul>` : "",
    button,
  ].join("");
}

/** The capacity line: online (over the configured capacity, when there is one), the console, and the attempt underway. */
function capacityLine({ health }: { health: FleetHealth }): string {
  const parts = [fleetCapacityText({ capacity: health.capacity }), `console ${health.console}`];
  if (health.recoveryPhase !== undefined) {
    parts.push(`recovery: ${health.recoveryPhase}`);
  }
  return `<p class="capacity">${escapeHtml({ text: parts.join(" · ") })}</p>`;
}

/**
 * The sessions page for one reading.
 *
 * @param health the reading, with the shell's own failure already folded in
 * @param recovery where the Recovery check stands, drawn under the seats
 * @param timeZone the zone times are read in; the machine's own when undefined
 * @returns the page's HTML
 */
export function fleetPageHtml({
  health,
  recovery,
  timeZone,
}: {
  health: FleetHealth;
  recovery: FleetRecoveryState;
  timeZone: string | undefined;
}): string {
  const nowIso = health.observedAtIso;
  const body = [
    reasonBlock({ reason: health.reason, unmapped: health.unmapped }),
    capacityLine({ health }),
    `<ul>${health.seats.map((seat) => seatRow({ nowIso, seat, timeZone })).join("")}</ul>`,
    recoveryBlock({ recovery }),
  ].join("");
  return documentOf({ body, title: "Sessions" });
}

/**
 * The sessions page as a `data:` URL.
 *
 * @param health the reading
 * @param recovery where the Recovery check stands
 * @param timeZone the zone times are read in; the machine's own when undefined
 * @returns the URL the window loads
 */
export function fleetPageUrl({
  health,
  recovery,
  timeZone,
}: {
  health: FleetHealth;
  recovery: FleetRecoveryState;
  timeZone: string | undefined;
}): string {
  return dataUrl({ html: fleetPageHtml({ health, recovery, timeZone }) });
}

/**
 * The sessions page while no reading exists: why, in one line, with the producer's text under the fold, and the
 * Recovery check, which needs no reading of the fleet to run.
 *
 * @param problem why `fleet health` produced nothing usable
 * @param recovery where the Recovery check stands
 * @returns the URL the window loads
 */
export function fleetUnreadableUrl({ problem, recovery }: { problem: string; recovery: FleetRecoveryState }): string {
  const body = reasonBlock({
    reason: {
      code: "FLEET_UNREADABLE",
      detail: "The sessions page reads the fleet every half minute and tries again by itself.",
      handStep: undefined,
      headline: "Slopweaver could not read the fleet.",
      raw: problem,
    },
    unmapped: [],
  });
  return dataUrl({ html: documentOf({ body: body + recoveryBlock({ recovery }), title: "Sessions" }) });
}

/**
 * The floating note for the one hand step: its sentence, its button, a close link, and why it reads this way under a
 * fold — progressive disclosure, so the note stays a sentence and the evidence is one click away. "Start recovery
 * again" also shows the command it runs, selectable, so the owner can see what pressing it does or run it by hand; no other
 * step has a command for the owner to paste, so no other step shows one.
 *
 * @param health the reading carrying the step
 * @param timeZone the zone times are read in; the machine's own when undefined
 * @returns the note's URL, or `undefined` when the reading offers no step
 */
export function fleetNoteUrl({
  health,
  timeZone,
}: {
  health: FleetHealth;
  timeZone: string | undefined;
}): string | undefined {
  const step = health.reason.handStep;
  if (step === undefined) {
    return undefined;
  }
  const why = noteWhy({ health, timeZone })
    .map((line) => `<li>${escapeHtml({ text: line })}</li>`)
    .join("");
  const body = [
    `<div id="${NOTE_FOLD_FRAGMENT.slice(1)}">`,
    `<p class="title">${escapeHtml({ text: step.note })}</p>`,
    `<a class="act" href="${escapeHtml({ text: hrefOf({ link: { kind: "act", stepId: step.id } }) })}">${escapeHtml({ text: step.label })}</a> `,
    `<a class="detail" href="${escapeHtml({ text: hrefOf({ link: { kind: "dismiss", stepId: step.id } }) })}">Not now</a>`,
    `<a href="${NOTE_FOLD_FRAGMENT}" class="fold-open">Why it reads this way</a><a href="#" class="fold-close">Why it reads this way</a><ul class="why fold">${why}</ul>`,
    ...(step.action.kind === "resume"
      ? [`<p class="detail">Or run it yourself:</p><pre>${escapeHtml({ text: RESUME_COMMAND })}</pre>`]
      : []),
    "</div>",
  ].join("");
  return dataUrl({ html: documentOf({ body, title: "Slopweaver fleet" }) });
}
