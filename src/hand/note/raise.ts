/**
 * Raising and taking down the floating note — the one effectful edge of `./panel.ts`, `./bundle.ts` and
 * `./liveness.ts`.
 *
 * Everything that decides anything is pure and sits in those files. This reads what is on disk for a step (through
 * `./standing.ts`, the read side, which also answers where a note stands), asks `./liveness.ts` whether to draw, writes
 * the bundle and hands it to `open`, which is the only synchronous
 * primitive that starts something outliving this process (see `./bundle.ts` for why that matters and why it is
 * not a way around `no-headless`).
 *
 * ## One bundle per raise, never one shared bundle
 *
 * Each raise writes its own `<token>/note.app` in the home's cache bundle directory (`./notePaths.ts`) and never
 * touches another. With one shared `note.app`, two raises close together rewrote the program before either
 * launched process had read it, so both could draw the same step under the same token and each believe it was the
 * one wanted. A bundle is only read at launch, so {@link sweepOldNotes} removes the ones past {@link BUNDLE_SWEEP_MS}.
 *
 * Every path is resolved once, by `./notePaths.ts`, and handed to `./panel.ts` as plain paths: the liveness files,
 * markers and triage pair in the home's runtime directory, the bundles in the cache. A directory that cannot be
 * named is the raise's refusal, never a fall back to the home.
 *
 * ## Best effort, with the failure reported rather than thrown
 *
 * The precedent is `../../browser/foreground.ts`: a macOS surface that cannot be raised leaves behaviour
 * exactly what it was and says so. The difference here is that the caller CAN act on it — the step is in the
 * register either way, and a verb that could not draw the note still tells the owner where to read it.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { errorMessage } from "../../lib/errorMessage.js";
import { err, ok, type Result } from "../../lib/result.js";
import { CONSOLE_URL_ENV, consoleBaseFrom } from "../consoleLink.js";
import { type HandStepError, HandStepErrors } from "../errors.js";
import type { KindAnswerOffer } from "../kindAnswers.js";
import type { HandHoldPorts } from "../statePorts.js";
import type { HandStep } from "../step.js";

import { handNoteBundleFiles } from "./bundle.js";
import { decideNoteRaise, raiseToken, type WhenLive } from "./liveness.js";
import { markerPaths } from "./markers.js";
import { type HandNotePaths, handNotePaths } from "./notePaths.js";
import { handNotePanelBuild, handNotePanelSource, type NoteLevel } from "./panel.js";
import { NEVER_LAUNCHED, reserveSlot, sweepReservations } from "./slots.js";
import { beatPath, failedPath, type LivePaths, livePaths, observe } from "./standing.js";

/** Owner-only permissions, as every note directory and file is, in the runtime directory and the cache alike. */
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const EXECUTABLE_MODE = 0o700;

/**
 * How old a bundle or a beat must be before a raise sweeps it, in milliseconds.
 *
 * A bundle is read once, when LaunchServices starts it, and a running panel re-writes its beat every second —
 * so ten minutes is far past any launch and any live beat, and small enough that `notes/` never grows past a
 * handful of entries.
 */
const BUNDLE_SWEEP_MS = 600_000;

/**
 * The bundle's own file name inside its token directory. macOS names the process after it, so it stays
 * `note` in Activity Monitor and the window list rather than a UUID.
 */
const NOTE_APP = "note.app";

/** One command, as argv — nothing here is ever joined into a shell line. */
export interface NoteCommand {
  readonly file: string;
  readonly args: readonly string[];
}

/** The seam every launch runs through, so a test drives the whole raise and touches no real app. */
export type NoteRun = (command: NoteCommand) => void;

/**
 * What a raise did: drew a note under a fresh token in the cascade slot it reserved, or found this step's note
 * up and kept it. A note of another step never stops a raise: notes stack.
 */
export type RaisedNote =
  | {
      readonly kind: "launched";
      readonly token: string;
      readonly slot: number;
      readonly bundlePath: string;
      readonly command: NoteCommand;
    }
  | { readonly kind: "kept" };

/**
 * The command that launches a written bundle.
 *
 * `-n` is not optional garnish. Without it `open` resolves the bundle ID, sees an instance of a note already
 * running and merely ACTIVATES it — so a second step posted while a first note is up draws nothing at all,
 * silently, which is the failure mode this whole feature exists to remove. Measured: `open -a`
 * against a running note left the pasteboard untouched and no window appeared, and `open -n -a` drew it.
 *
 * @param bundlePath the `.app` directory
 * @returns `open -n -a <bundle>`
 */
function openNoteCommand({ bundlePath }: { bundlePath: string }): NoteCommand {
  return { args: ["-n", "-a", bundlePath], file: "open" };
}

/**
 * Whether this machine has the surfaces at all.
 *
 * @param platform `process.platform`
 * @returns `undefined` when it does, the refusal when it does not
 */
export function macosOnly({ platform }: { platform: string }): HandStepError | undefined {
  if (platform === "darwin") {
    return undefined;
  }
  return HandStepErrors.notThisPlatform({ platform });
}

/**
 * Everything a raise that draws writes before it launches: its slot reservation, the bundle, then the want.
 *
 * @param bundlePath where this raise's app bundle goes
 * @param paths the home's resolved note directories, which the panel is handed as plain paths
 * @param live the step's live paths
 * @param nowMs the instant old bundles and slots are swept against
 * @param token this raise's fresh token
 * @param level the window level the note floats at
 * @param kindAnswers which kind answers the note's More… page offers
 * @returns the cascade slot the note draws in
 */
function writeRaise({
  bundlePath,
  kindAnswers,
  level,
  live,
  nowMs,
  paths,
  step,
  token,
}: {
  bundlePath: string;
  kindAnswers: KindAnswerOffer;
  level: NoteLevel;
  live: LivePaths;
  nowMs: number;
  paths: HandNotePaths;
  step: HandStep;
  token: string;
}): number {
  mkdirSync(paths.dismissDir, { mode: DIR_MODE, recursive: true });
  sweepOldNotes({ appsDir: paths.appsDir, liveDir: live.liveDir, nowMs });
  clearMarkers({ id: step.id, markerDir: paths.dismissDir });
  const slot = reserveSlot({ id: step.id, level, liveDir: live.liveDir, nowMs, token });
  writeBundle({
    bundlePath,
    panelSource: handNotePanelSource({
      beatPath: beatPath({ id: step.id, liveDir: live.liveDir, token }),
      consoleBase: consoleBaseFrom({ configured: process.env[CONSOLE_URL_ENV] }),
      kindAnswers,
      level,
      liveDir: live.liveDir,
      markerDir: paths.dismissDir,
      slot,
      step,
      token,
      triage: paths.triage,
      wantPath: live.wantPath,
    }),
  });
  writeFileSync(live.wantPath, `${token}\n`, { mode: FILE_MODE });
  return slot;
}

/**
 * Write the note's bundle for one step and launch it — or keep the note already up, under `keep`.
 *
 * The marker directory is CLEARED of this step's own markers first: a step the owner snoozed yesterday
 * would otherwise leave a marker that closes today's note the instant it opens. A raise that keeps writes
 * nothing at all, least of all that — it would clear an answer the standing note may be about to give.
 *
 * The wanted token is written BEFORE the launch, so the newest raise is decided by the order raises
 * happened. A raise that fails anywhere after its slot reservation leaves a tombstone for its own token, so a
 * note that never drew does not suppress the next raise of its step. One that never called `open` frees its slot at
 * once; one whose launch failed holds it through the startup window, since a launcher may report failure for a
 * panel still starting (`./slots.ts`). Nothing here closes
 * another step's note: notes stack, each in its own cascade slot (`./cascade.ts`), and a replaced note of THIS
 * step closes only once the new one has drawn, so a raise that fails leaves whatever was up where it was.
 *
 * @param step the step to draw
 * @param home the state home
 * @param run the launch seam
 * @param whenLive what to do when this step's note is already up — see `./liveness.ts`
 * @param level the window level the note floats at — a meeting's prep note draws above ordinary notes
 * @param nowIso the instant the liveness check judges at
 * @param kindAnswers which kind answers its More… page offers — `NO_KIND_ANSWERS` for a step no monitor speaks for
 * @param holds the Later and snooze stores a launched note releases
 * @returns what the raise did, or the failure — a launched note whose holds would not release among them
 */
export async function raiseHandNote({
  step,
  home,
  holds,
  run,
  whenLive,
  level,
  nowIso,
  kindAnswers,
}: {
  step: HandStep;
  home: string;
  holds: HandHoldPorts;
  run: NoteRun;
  whenLive: WhenLive;
  level: NoteLevel;
  nowIso: string;
  kindAnswers: KindAnswerOffer;
}): Promise<Result<RaisedNote, HandStepError>> {
  // Resolved once, before anything is claimed: a refusal here leaves nothing to withdraw.
  const resolved = handNotePaths({ home });
  if (resolved.isErr()) {
    return err(resolved.error);
  }
  const paths = resolved.value;
  const live = livePaths({ id: step.id, liveDir: paths.liveDir });
  const nowMs = Date.parse(nowIso);
  const token = raiseToken({ atMs: Date.now(), unique: randomUUID() });
  const bundlePath = join(paths.appsDir, token, NOTE_APP);
  // Every failure past this point takes back whatever this raise claimed (`markRaiseFailed`), on BOTH paths: a want
  // or a slot left naming a note never drawn reads as one still starting, a raise kept and a slot held, unexplained.
  let slot: number;
  try {
    mkdirSync(live.liveDir, { mode: DIR_MODE, recursive: true });
    const decision = decideNoteRaise({
      currentBuild: handNotePanelBuild(),
      nowMs,
      observation: observe({ id: step.id, paths: live }),
      whenLive,
    });
    if (decision === "keep") {
      return ok({ kind: "kept" });
    }
    slot = writeRaise({ bundlePath, kindAnswers, level, live, nowMs, paths, step, token });
  } catch (cause) {
    markRaiseFailed({ launched: false, liveDir: live.liveDir, token });
    return err(HandStepErrors.surfaceFailed({ cause: errorMessage({ error: cause }), surface: "note" }));
  }
  const command = openNoteCommand({ bundlePath });
  try {
    run(command);
  } catch (cause) {
    markRaiseFailed({ launched: true, liveDir: live.liveDir, token });
    return err(HandStepErrors.surfaceFailed({ cause: errorMessage({ error: cause }), surface: "note" }));
  }
  const released = await releaseHolds({ holds, home, id: step.id });
  return released.map((): RaisedNote => ({ bundlePath, command, kind: "launched", slot, token }));
}

/**
 * Forget the older Later and the snooze that held one step's note down, once its note is up again.
 *
 * Only once the launch went through is the note back up, so only then does either stop holding it down:
 * forgotten before, a failed launch would erase a lapsed snooze `hand wake` retries next tick.
 *
 * @param holds the Later and snooze stores
 * @param home the state home
 * @param id the step whose note was raised
 * @returns nothing once both are gone, or the first store's refusal
 */
async function releaseHolds({
  holds,
  home,
  id,
}: {
  holds: HandHoldPorts;
  home: string;
  id: string;
}): Promise<Result<void, HandStepError>> {
  const later = await holds.laterPresses.forget({ home, id });
  if (later.isErr()) {
    return err(later.error);
  }
  return (await holds.snoozes.forget({ home, id })).map(() => undefined);
}

/**
 * Take back what a failed raise claimed by leaving a tombstone for its OWN token, never by deleting a file.
 *
 * A step's want is a shared file a newer raise may have rewritten a moment ago, so reading it and then deleting
 * it could remove that newer claim. The tombstone names this raise alone; every
 * reader — a raise's `observe`, a panel's `failedRaise`, the slot reservations (`./slots.ts`) — treats a want or
 * a slot naming it as never written.
 *
 * Best effort by design: it runs on a path that is already reporting a failure, and a claim it could not
 * mark ages out of the startup window on its own.
 *
 * @param liveDir the live directory
 * @param token this raise's own token
 * @param launched whether `open` was called: a raise that never launched frees its slot at once, one whose launch
 *   failed holds it through the startup window, since its panel may yet start
 */
function markRaiseFailed({ liveDir, token, launched }: { liveDir: string; token: string; launched: boolean }): void {
  const text = launched ? "launch failed" : NEVER_LAUNCHED;
  try {
    writeFileSync(failedPath({ liveDir, token }), `${text}\n`, { mode: FILE_MODE });
  } catch {
    // Reported by the caller as the failure it is; the startup window bounds what is left behind.
  }
}

/**
 * Remove bundles, beats and failed-raise tombstones past {@link BUNDLE_SWEEP_MS}, and every slot reservation
 * whose note no longer holds it. A bundle is read only at launch, a live panel re-writes its beat every second,
 * and a tombstone matters only while its token's want is inside the startup window, so nothing this removes is
 * still in use; a reservation is judged by its note, never its own age, since a note may stand for hours.
 *
 * @param appsDir where the per-raise token directories are
 * @param liveDir where the beats are
 * @param nowMs the instant being judged at
 */
function sweepOldNotes({ appsDir, liveDir, nowMs }: { appsDir: string; liveDir: string; nowMs: number }): void {
  mkdirSync(appsDir, { mode: DIR_MODE, recursive: true });
  sweepReservations({ liveDir, nowMs });
  // An entry gone between the listing and the stat was removed by a closing note or another raise: not old.
  const old = ({ path }: { path: string }): boolean => {
    const stamped = statSync(path, { throwIfNoEntry: false });
    return stamped !== undefined && nowMs - stamped.mtimeMs > BUNDLE_SWEEP_MS;
  };
  for (const name of readdirSync(appsDir)) {
    const path = join(appsDir, name);
    if (old({ path })) {
      rmSync(path, { force: true, recursive: true });
    }
  }
  for (const name of readdirSync(liveDir)) {
    const path = join(liveDir, name);
    if ((name.endsWith(".beat") || name.endsWith(".failed")) && old({ path })) {
      rmSync(path, { force: true });
    }
  }
}

/**
 * Write every file of the bundle, creating each one's directory first.
 *
 * @param bundlePath the `.app` directory
 * @param panelSource the composed JXA program
 */
function writeBundle({ bundlePath, panelSource }: { bundlePath: string; panelSource: string }): void {
  for (const file of handNoteBundleFiles({ panelSource })) {
    const path = join(bundlePath, ...file.relativePath.split("/"));
    mkdirSync(dirname(path), { mode: DIR_MODE, recursive: true });
    writeFileSync(path, file.contents, { mode: FILE_MODE });
    if (file.executable) {
      chmodSync(path, EXECUTABLE_MODE);
    }
  }
}

/**
 * Remove any marker this step already carries, so a stale one cannot close a fresh note.
 *
 * @param markerDir where markers live
 * @param id the step's id
 */
function clearMarkers({ markerDir, id }: { markerDir: string; id: string }): void {
  for (const path of markerPaths({ id, markerDir })) {
    rmSync(path, { force: true });
  }
}
