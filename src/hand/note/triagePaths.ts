/**
 * Where a floating note and the desktop shell meet over rapid triage: the shell writes whether
 * triage is on to `state.json` while it runs, and a note's Pause timer and Triage off buttons each drop one file into
 * `commands/`, which the shell takes and hands the voice's page. Both sit in the home's runtime directory
 * (`../../stateRuntime.ts` `handRuntimePaths`); the shell spells the same two paths itself
 * (`desktop/src/triageRuntime.ts`), since it is its own project and imports nothing from here.
 */
import type { HandRuntimePaths } from "../../stateRuntime.js";

/** The two places a note reads and writes for triage. */
export interface TriageNotePaths {
  /** The shell's projection: `{"on":…,"paused":…,"writtenMs":…}`, rewritten every half second while triage is on. */
  readonly statePath: string;
  /** Where a press lands as `<13-digit ms>-<uuid>.pause|resume|off`. */
  readonly commandsDir: string;
}

/**
 * The triage paths out of a home's resolved runtime paths.
 *
 * @param runtime the home's note runtime paths, already resolved
 * @returns `<runtime>/hand/triage/state.json` and `<runtime>/hand/triage/commands`
 */
export function triageNotePaths({ runtime }: { runtime: HandRuntimePaths }): TriageNotePaths {
  return { commandsDir: runtime.triageCommandsDir, statePath: runtime.triageStateJson };
}
