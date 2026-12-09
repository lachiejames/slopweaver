/**
 * Where one state home's floating-note files sit, resolved once and handed down as plain paths: the liveness files,
 * the answer markers and the triage pair in the home's runtime directory (`../../stateRuntime.ts`
 * `handRuntimePaths`), and the per-raise bundles in the cache (`../../cacheHome.ts` `handNoteAppsDir`).
 *
 * Every one of them is process-lifetime or rebuildable, so none belongs in the home. A directory that cannot be
 * named or trusted is a typed refusal here, never a fall back to the home: a note written there would be the very
 * writer this layout removes.
 */
import { handNoteAppsDir } from "../../cacheHome.js";
import { err, ok, type Result } from "../../lib/result.js";
import { type HandRuntimePaths, handRuntimePaths } from "../../stateRuntime.js";
import { type HandStepError, HandStepErrors } from "../errors.js";

import { type TriageNotePaths, triageNotePaths } from "./triagePaths.js";

/** Everything a raise writes and a panel reads, already resolved for one home. */
export interface HandNotePaths {
  /** Each step's want, each panel's beat, each raise's slot and tombstone, and the slot lock. */
  readonly liveDir: string;
  /** The answers a panel, a settle or a CLI press leaves. */
  readonly dismissDir: string;
  /** This home's bundle directory: one `<token>/note.app` per raise. */
  readonly appsDir: string;
  /** The desktop shell's triage projection and command inbox. */
  readonly triage: TriageNotePaths;
}

/**
 * The home's note runtime paths, a refusal typed as a hand-step failure.
 *
 * @param home the state home the notes belong to
 * @returns the runtime paths, or why the runtime directory is unavailable
 */
export function handNoteRuntime({ home }: { home: string }): Result<HandRuntimePaths, HandStepError> {
  return handRuntimePaths({ home }).mapErr((error) => HandStepErrors.noteFilesUnavailable({ cause: error.message }));
}

/**
 * The directory a note's answers land in, for a reader or writer that needs nothing else.
 *
 * @param home the state home the notes belong to
 * @returns `<runtime>/hand/dismiss`, or why the runtime directory is unavailable
 */
export function handNoteDismissDir({ home }: { home: string }): Result<string, HandStepError> {
  return handNoteRuntime({ home }).map((runtime) => runtime.dismissDir);
}

/**
 * Every path a raise needs, runtime and cache resolved together.
 *
 * @param home the state home the notes belong to
 * @returns the paths, or the first directory that could not be named or trusted
 */
export function handNotePaths({ home }: { home: string }): Result<HandNotePaths, HandStepError> {
  const runtime = handNoteRuntime({ home });
  if (runtime.isErr()) {
    return err(runtime.error);
  }
  const appsDir = handNoteAppsDir({ home });
  if (appsDir.isErr()) {
    return err(HandStepErrors.noteFilesUnavailable({ cause: appsDir.error.message }));
  }
  return ok({
    appsDir: appsDir.value,
    dismissDir: runtime.value.dismissDir,
    liveDir: runtime.value.liveDir,
    triage: triageNotePaths({ runtime: runtime.value }),
  });
}
