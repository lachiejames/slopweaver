/**
 * Where a Codex pass's PROCESS-LIFETIME files live: its scratch workspace and its live heartbeat log, both under the
 * home's runtime directory (`../stateRuntime.ts`), never under `$SLOPWEAVER_HOME`.
 *
 * Both once sat in `$SLOPWEAVER_HOME/orchestration`, which made the home the busiest directory on the machine: a pass
 * may clone, install and build inside its scratch, and one hour of ordinary passes wrote 1,304 files there (repro:
 * `find "$SLOPWEAVER_HOME/orchestration" -mmin -60 -type f | wc -l` on a pre-move home). Neither is worth keeping past the
 * pass that made it — the answer of record is the pass's artifact, and the log is a tail for a reader watching a
 * backgrounded pass — so they meet the runtime directory's test: losing them to a reboot loses nothing a reader
 * relies on.
 *
 * ## Why the scratch name is a short hash, not the pass id
 *
 * The pass's shell temp is `<scratch>/.tmp` (`./passWorkspace.ts`), and tools bind Unix sockets there — `tsx` makes
 * `<tmp>/tsx-<uid>/<pid>.pipe`. darwin caps a socket path at 104 bytes, and `/tmp` is a link to `/private/tmp`, which
 * is the spelling a socket's path is measured in. A full 36-character id under the 32-character home key would
 * overrun that with a socket name of ordinary length, so the scratch is named by the first {@link SCRATCH_NAME_HEX}
 * hex characters of the id's SHA-256 under a two-letter directory. The budget is asserted rather than trusted
 * (`src/__tests__/unit/codex/passRuntimePaths.test.ts`). Two ids sharing a prefix cannot share a scratch: it is
 * created EXCLUSIVELY (`./passScratchStore.ts`), so the second is refused, never merged.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";

import type { Result } from "#lib/result.js";

import { homeRuntimeDir, type RuntimeDirectoryError } from "../stateRuntime.js";

/**
 * How many hex characters of the id's SHA-256 name a scratch: 40 bits, against a handful of passes at once. Ten, not
 * twelve, because twelve under a five-digit uid puts `tsx`'s socket one byte past darwin's limit.
 */
const SCRATCH_NAME_HEX = 10;

/** The two process-lifetime directories every Codex pass of one home uses. */
export interface CodexPassRuntimePaths {
  /** `<runtime>/cp` — one exclusively-created scratch workspace per running pass. */
  readonly scratchRoot: string;
  /** `<runtime>/codex-stream` — one `stream-<pass>-<pid>.log` heartbeat per pass process. */
  readonly streamRoot: string;
}

/**
 * The pass directories under one home's runtime directory. Pure.
 *
 * @param directory the home's runtime directory, from `homeRuntimeDir`
 * @returns both paths, neither created
 */
export function codexPassRuntimePathsUnder({ directory }: { directory: string }): CodexPassRuntimePaths {
  return { scratchRoot: join(directory, "cp"), streamRoot: join(directory, "codex-stream") };
}

/**
 * The pass directories for one home, under its runtime directory (made owner-only when absent).
 *
 * @param home the Slopweaver home the passes run for
 * @returns both paths, or why the runtime directory is unavailable
 */
export function codexPassRuntimePaths({
  home,
}: {
  home: string;
}): Result<CodexPassRuntimePaths, RuntimeDirectoryError> {
  return homeRuntimeDir({ home }).map((directory) => codexPassRuntimePathsUnder({ directory }));
}

/**
 * The one scratch a pass id is given under a scratch root. Pure.
 *
 * @param scratchRoot `<runtime>/cp`
 * @param artifactId the pass id; any string, since only its digest reaches the path
 * @returns `<scratchRoot>/<first 10 hex of sha256(id)>`
 */
export function passScratchPath({ scratchRoot, artifactId }: { scratchRoot: string; artifactId: string }): string {
  const name = createHash("sha256").update(artifactId, "utf8").digest("hex").slice(0, SCRATCH_NAME_HEX);
  return join(scratchRoot, name);
}
