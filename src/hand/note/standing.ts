/**
 * Where one step's note stands — the READ side of the liveness protocol `./raise.ts` writes: the want a raise leaves,
 * the beat a panel leaves, the tombstone a failed raise leaves, the markers a press or a settle leaves, and the two
 * stores that hold a note down once its marker is consumed (the owner's Later and snooze).
 *
 * Every file is read under the home's runtime `hand/live` and `hand/dismiss` (`./notePaths.ts`); the protocol, and who
 * writes which file, is `./liveness.ts`. A store that will not answer is a typed refusal, never `absent`: a re-raise
 * reading it so would draw a note the owner put down.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "../../lib/errorMessage.js";
import { err, ok, type Result } from "../../lib/result.js";
import { type HandStepError, HandStepErrors } from "../errors.js";
import { snoozeActive } from "../snooze.js";
import type { HandHoldPorts } from "../statePorts.js";

import { type NoteObservation, noteShowing } from "./liveness.js";
import { markerPaths } from "./markers.js";
import { handNoteRuntime } from "./notePaths.js";

/** The files one step's liveness protocol reads and writes. See `./liveness.ts` for who writes which. */
export interface LivePaths {
  /** The newest raise's token, written by the raiser alone. */
  readonly wantPath: string;
  /** The live directory, where every panel's `<id>.<token>.beat` and every raise's `<token>.slot` sits. */
  readonly liveDir: string;
}

/**
 * The liveness files for one step, under the home's runtime `hand/live` — the protocol is `./liveness.ts`.
 *
 * @param liveDir the home's resolved live directory (`./notePaths.ts`)
 * @param id the step's id — a validated slug, so it is a safe file name
 * @returns where its wanted token lives, and the directory its beats sit in
 */
export function livePaths({ liveDir, id }: { liveDir: string; id: string }): LivePaths {
  return { liveDir, wantPath: join(liveDir, `${id}.want`) };
}

/**
 * The beat file one panel of one step writes.
 *
 * @param liveDir the live directory
 * @param id the step's id
 * @param token the panel's raise token
 * @returns the beat's path
 */
export function beatPath({ liveDir, id, token }: { liveDir: string; id: string; token: string }): string {
  return join(liveDir, `${id}.${token}.beat`);
}

/**
 * Read one file's text and modification time, or `undefined` when it is not there.
 *
 * Only a MISSING file is absence. Any other failure — a permission, a directory where a file should be — is
 * thrown, and the raise or standing that asked reports it: reading it as "no note is up" would draw a second one over
 * it.
 *
 * @param path the file
 * @returns its trimmed text and mtime, or `undefined`
 */
function readStamped({ path }: { path: string }): { text: string; atMs: number } | undefined {
  try {
    // Whole milliseconds, like every instant it is judged against: an ISO clock read in the same millisecond as a
    // write would otherwise put that write a fraction of a millisecond in its future, which `fresh` refuses.
    return { atMs: Math.floor(statSync(path).mtimeMs), text: readFileSync(path, "utf8").trim() };
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") {
      return undefined;
    }
    throw cause;
  }
}

/**
 * The tombstone a failed raise leaves for its own token, in place of deleting what it wrote.
 *
 * @param liveDir the live directory
 * @param token the failed raise's token
 * @returns `<liveDir>/<token>.failed`
 */
export function failedPath({ liveDir, token }: { liveDir: string; token: string }): string {
  return join(liveDir, `${token}.failed`);
}

/**
 * Whether the raise that wrote a token failed — its want is then read as never written.
 *
 * @param liveDir the live directory
 * @param token the token a want names
 * @returns true when that raise left a tombstone
 */
function raiseFailed({ liveDir, token }: { liveDir: string; token: string }): boolean {
  return readStamped({ path: failedPath({ liveDir, token }) }) !== undefined;
}

/**
 * What is on disk for one step: whether a raise is wanted, and whether that raise's panel is beating.
 *
 * @param paths the step's liveness files
 * @param id the step's id
 * @returns the observation `./liveness.ts` decides over
 */
export function observe({ paths, id }: { paths: LivePaths; id: string }): NoteObservation {
  const want = readStamped({ path: paths.wantPath });
  if (want === undefined || want.text.length === 0 || raiseFailed({ liveDir: paths.liveDir, token: want.text })) {
    return { kind: "absent" };
  }
  const beat = readStamped({ path: beatPath({ id, liveDir: paths.liveDir, token: want.text }) });
  if (beat === undefined) {
    return { kind: "wanted", wantedAtMs: want.atMs };
  }
  return { beat: { atMs: beat.atMs, build: beat.text }, kind: "wanted", wantedAtMs: want.atMs };
}

/** Where one step's note stands: on the owner's screen or starting, taken down by them or a settle, or neither. */
export type NoteStanding = "up" | "dismissed" | "absent";

/**
 * What one step's note FILES say, before any store is asked: on screen, put down by a marker a panel or a settle left, or
 * neither.
 *
 * @param id the step's id
 * @param home the state home
 * @param clock the instant the note's beat is judged at, read once the note's files have been
 * @returns what the files say, or the failure to read them
 */
function noteFilesStanding({
  id,
  home,
  clock,
}: {
  id: string;
  home: string;
  clock: () => string;
}): Result<"up" | "marked" | "unmarked", HandStepError> {
  const runtime = handNoteRuntime({ home });
  if (runtime.isErr()) {
    return err(runtime.error);
  }
  try {
    const observation = observe({ id, paths: livePaths({ id, liveDir: runtime.value.liveDir }) });
    if (noteShowing({ nowMs: Date.parse(clock()), observation })) {
      return ok("up");
    }
    const marked = markerPaths({ id, markerDir: runtime.value.dismissDir }).some(
      (path) => readStamped({ path }) !== undefined,
    );
    return ok(marked ? "marked" : "unmarked");
  } catch (cause) {
    return err(HandStepErrors.surfaceFailed({ cause: errorMessage({ error: cause }), surface: "note" }));
  }
}

/**
 * Whether one step's note is on the owner's screen now, by its files alone — {@link noteStanding}'s first question, for a
 * reader that asks nothing else and so needs no store.
 *
 * @param id the step's id
 * @param home the state home
 * @param clock the instant the note's beat is judged at
 * @returns true while the note is up, or the failure to read its files
 */
export function noteUpNow({
  id,
  home,
  clock,
}: {
  id: string;
  home: string;
  clock: () => string;
}): Result<boolean, HandStepError> {
  return noteFilesStanding({ clock, home, id }).map((standing) => standing === "up");
}

/**
 * Where one step's note stands now — on screen by {@link noteShowing}, on whatever build drew it — plus the two
 * markers a panel or a settle leaves, the owner's Later once a reconcile has consumed its marker, and the owner's snooze
 * until it lapses (`../laterPressStore.ts`, `../snoozeStorePort.ts`). `absent` is the case no register row shows: a
 * raise that failed, a panel that died, or a machine that restarted under it. A note of another step never takes this
 * one down, so `absent` is never "another note is up".
 *
 * Two false `absent`s this avoids, both of which refused `tick close` while the note was in front of the owner.
 * The instant is taken AFTER the files are read, so a live panel's beat — re-written about once a second —
 * can never land in its future; judged before the read, a beat written in between read as a clock stepped back. And
 * the build is not asked: a note drawn by the program before this checkout's last `panel.ts` change is still up,
 * though the next raise replaces it.
 *
 * @param id the step's id
 * @param home the state home
 * @param holds the Later and snooze stores
 * @param clock the instant the note's beat is judged at, read once the note's files have been
 * @returns the standing, or the failure to read the files or the stores it sits in
 */
export async function noteStanding({
  id,
  home,
  holds,
  clock,
}: {
  id: string;
  home: string;
  holds: HandHoldPorts;
  clock: () => string;
}): Promise<Result<NoteStanding, HandStepError>> {
  const files = noteFilesStanding({ clock, home, id });
  if (files.isErr()) {
    return err(files.error);
  }
  if (files.value === "up") {
    return ok("up");
  }
  if (files.value === "marked") {
    return ok("dismissed");
  }
  // The stores AFTER the marker: a reconcile records the owner's Later or snooze before it removes the marker, so a
  // marker gone at the first read is already a store entry at the second, and that press never reads as absent.
  const later = await holds.laterPresses.stands({ home, id });
  if (later.isErr()) {
    return err(later.error);
  }
  if (later.value) {
    return ok("dismissed");
  }
  const snoozed = await holds.snoozes.find({ home, id });
  if (snoozed.isErr()) {
    return err(snoozed.error);
  }
  const held = snoozed.value !== undefined && snoozeActive({ nowIso: clock(), untilIso: snoozed.value.untilIso });
  return ok(held ? "dismissed" : "absent");
}
