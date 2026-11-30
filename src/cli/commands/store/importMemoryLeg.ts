/**
 * `store import-fleet --only memory` — the memory files alone, into `authored_body` and `authored_file`: Claude
 * Code's auto-memory, mirrored into `claude-memory/` first, and the pruned `memory-deindexed-*` directories.
 *
 * Against the default home the walk is preceded by the auto-memory mirror
 * (`../../../store/fleet/claudeMemoryMirror.ts`): each `~/.claude/projects/<project-dir>/memory` is copied into
 * `claude-memory/<project-dir>/`, so the walk carries it like any other authored file. The walk itself is the
 * authored leg's runner (`./importAuthoredLeg.ts`) over the `memory` selection
 * (`../../../store/fleet/authoredSelection.ts`), which lists the home's top level and enters the memory directories
 * only — never `talk/`, never a top-level boot file. Every refusal, the secret scan and `authored_absent` work as
 * they do for the authored leg; the authored leg's retention step does not run, because no path it reconciles is
 * under a memory directory.
 *
 * A row that runs this leg alone, `store-import-memory-nightly` (`../../../live/automation/standingStoreRows.ts`),
 * is how the store gets the memory files every night without the nightly import also walking the call turns.
 */
import { stateHomePaths } from "../../../stateHome.js";
import type { StoreClient } from "../../../store/client.js";
import { syncClaudeMemoryMirror } from "../../../store/fleet/claudeMemorySync.js";
import { type FleetImportError, FleetImportErrors } from "../../../store/fleet/errors.js";

import { runAuthoredSelectionLeg } from "./importAuthoredLeg.js";
import type { LegOutcome } from "./importFleetCore.js";

/**
 * Mirror Claude Code's auto-memory into the home, so the walk that follows carries it — or on a dry run only
 * plan it, since a dry run writes nothing. A corpus or mirror directory that would not read is a refusal, like
 * an authored directory that would not read; the mirror's own files are then scanned by the walk as usual.
 *
 * @param projectsDir Claude Code's `~/.claude/projects`
 * @param home the state home the mirror lives under
 * @param apply whether to write the mirror
 * @param now the current epoch milliseconds
 * @param refused where a failure is recorded
 * @returns the note lines
 */
function claudeMemoryNotes({
  projectsDir,
  home,
  apply,
  now,
  refused,
}: {
  projectsDir: string;
  home: string;
  apply: boolean;
  now: number;
  refused: FleetImportError[];
}): readonly string[] {
  const synced = syncClaudeMemoryMirror({ apply, mirrorRoot: stateHomePaths({ home }).claudeMemory, now, projectsDir });
  if (synced.isErr()) {
    refused.push(
      FleetImportErrors.unstorableAuthoredFile({
        path: projectsDir,
        reason: `Claude Code's projects directory would not list, so no auto-memory was mirrored: ${synced.error}`,
      }),
    );
    return [];
  }
  const { plan, corpora, recent, unreadable } = synced.value;
  for (const failure of unreadable) {
    refused.push(
      FleetImportErrors.unstorableAuthoredFile({
        path: failure.locator,
        reason: `the auto-memory directory would not read, so its mirror was left as it was: ${failure.why}`,
      }),
    );
  }
  const verb = apply ? "" : "would be ";
  return [
    `${String(corpora)} Claude auto-memory corpus(es) mirrored into claude-memory: ${String(plan.write.length)} file(s) ${verb}written, ${String(plan.remove.length)} ${verb}removed, ${String(plan.retire.length)} replaced version(s) ${verb}kept in an attic`,
    ...(recent.length === 0
      ? []
      : [`  left out, changed in the last minute: ${recent.join(", ")} — mirrored on the next pass`]),
  ];
}

/**
 * Mirror the auto-memory, then project the memory directories and, unless this is a dry run, write the rows.
 *
 * @param client the open connection, or `undefined` on a dry run
 * @param home the state home whose memory directories are read
 * @param claudeProjects Claude Code's `~/.claude/projects`, whose auto-memory is mirrored into the home before
 *   the walk — given only for the default home, so an import against a throwaway `--home` never reads the
 *   operator's corpora
 * @param now the current epoch milliseconds, for the mirror's quiet window
 * @returns what this leg did — `written` is new bodies plus new locations, so a re-run over an unchanged home
 *   reports zero
 */
export async function runMemoryLeg({
  client,
  home,
  claudeProjects,
  now = Date.now(),
}: {
  client: StoreClient | undefined;
  home: string;
  claudeProjects?: string;
  now?: number;
}): Promise<LegOutcome> {
  return runAuthoredSelectionLeg({
    client,
    home,
    run: {
      leg: "memory",
      mirror: (refused) =>
        claudeProjects === undefined
          ? []
          : claudeMemoryNotes({ apply: client !== undefined, home, now, projectsDir: claudeProjects, refused }),
    },
  });
}
