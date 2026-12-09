/**
 * Where one invocation's passes run and are kept, resolved once before admission: the scratch root under the home's
 * runtime directory, and the publication — the store the record goes to and the cache its artifact is written into.
 * Resolved BEFORE anything is claimed or spent, so a directory that cannot be trusted stops the pass for free.
 */
import { passArtifactRoot } from "../../../codex/artifactCache.js";
import type { PassPublication } from "../../../codex/passPersist.js";
import { codexPassRuntimePaths } from "../../../codex/passRuntimePaths.js";
import { err, ok, type Result } from "../../../lib/result.js";
import type { CodexDeps } from "./passDeps.js";

/** Where a pass runs and where it is kept. */
export interface PassPlacement {
  readonly publication: PassPublication;
  readonly scratchRoot: string;
}

/** Which directory a pass could not be placed in, and the resolver's own reason. */
export interface PassPlacementError {
  readonly missing: "artifact cache" | "scratch";
  readonly message: string;
}

/**
 * The one line a verb prints when a pass has nowhere to run or be kept.
 *
 * @param verb the verb's own name, which opens the line
 * @param error the directory that could not be resolved, and why
 * @returns `<verb>: no <directory> for the pass: <reason>`
 */
export function passPlacementLine({ error, verb }: { error: PassPlacementError; verb: string }): string {
  return `${verb}: no ${error.missing} for the pass: ${error.message}`;
}

/**
 * Resolve where this home's passes run and are kept.
 *
 * @param deps the seams the invocation runs over, whose pass port publishes
 * @param home the Slopweaver home the passes run for
 * @returns the placement, or which directory is unavailable and why
 */
export function passPlacement({
  deps,
  home,
}: {
  deps: Pick<CodexDeps, "passPort">;
  home: string;
}): Result<PassPlacement, PassPlacementError> {
  const runtimePaths = codexPassRuntimePaths({ home });
  if (runtimePaths.isErr()) {
    return err({ message: runtimePaths.error.message, missing: "scratch" });
  }
  const artifactRoot = passArtifactRoot({ home });
  if (artifactRoot.isErr()) {
    return err({ message: artifactRoot.error.message, missing: "artifact cache" });
  }
  return ok({
    publication: { artifactRoot: artifactRoot.value, home, passPort: deps.passPort },
    scratchRoot: runtimePaths.value.scratchRoot,
  });
}
