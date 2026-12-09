/**
 * A pass's scratch workspace: made exclusively when the pass starts, removed by the pass itself once its artifact is
 * published. Both under the home's runtime directory (`./passRuntimePaths.ts`), never the home.
 *
 * ## Why the scratch is the whole write boundary
 *
 * The sandbox is `workspace-write`, so Codex may write freely inside its working directory — and this is that
 * directory. The repository is not it, and is not in `additionalDirectories` either, which is why the repo stays
 * unwritable while Codex is otherwise free to run commands and save its own intermediate work. `workspace-write`
 * would ALSO open `$TMPDIR` and `/tmp`, where the snapshot pool a review reads lives, so the pass's overrides close
 * both and its shell temp moves to the `.tmp` minted here, inside this directory (`./passWorkspace.ts`). A scratch
 * under `/tmp` is still writable: the working directory is a writable root of its own, whatever `/tmp` is
 * (`src/__tests__/subprocess/codex/scratchConfinement.test.ts` proves both halves).
 *
 * ## Why the pass removes it, and what it checks first
 *
 * A pass may clone the repository, install dependencies or build inside its scratch, so a scratch left behind is a
 * multi-gigabyte tree. There is no daemon to sweep it (AGENTS.md rule 2), and the pass is the one process that KNOWS
 * which scratch is its own, so it takes that one directory when it finishes — and only after its record is
 * published (`./passPersist.ts`), so a pass whose answer was not kept leaves its working tree for inspection. The
 * removal refuses any path but the one this pass's id names under this root, and refuses a root or a scratch that is
 * a link, since a removal there would land wherever it resolves. A reboot removes anything a killed pass left.
 *
 * What this cannot do: a process the pass left running in the background with its cwd in the scratch is not
 * detected. The pass contract is that commands finish with the turn, and a one-time process scan would itself race.
 */
import { mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";

import { err, ok, type Result } from "#lib/result.js";

import { type HomeReclaimError, HomeReclaimErrors } from "../home/reclaim/errors.js";
import { rootIsRealDirectory, sizeScratch } from "../home/reclaim/run.js";
import { removeEntry } from "../home/reclaim/scan.js";
import type { IngestError } from "../lib/ingestError.js";
import { safeFs } from "../lib/safeBoundary.js";
import { passScratchPath } from "./passRuntimePaths.js";
import { passTempDirectory } from "./passWorkspace.js";

/** Directory mode: owner-only. A scratch holds a copy of private source and the model's working files. */
const DIR_MODE = 0o700;

/**
 * Create one pass's scratch EXCLUSIVELY, with its shell temp inside it, and return its absolute path.
 *
 * Exclusive (`recursive: false`) so two passes can never share a working directory: a second pass whose id hashes
 * to the same name is refused rather than joining the first, and a scratch a killed pass left behind is never
 * adopted by a new one. The scratch no longer sits beside the pass's record directory, so it cannot refuse an id
 * whose record already exists: the record directory's own exclusive create (`./artifactStore.ts`) is that check.
 *
 * @param scratchRoot `<runtime>/cp`, from `codexPassRuntimePaths`
 * @param artifactId the pass id
 * @returns the absolute scratch path, or a typed io error
 */
export function mintPassScratch({
  scratchRoot,
  artifactId,
}: {
  scratchRoot: string;
  artifactId: string;
}): Result<string, IngestError> {
  const scratch = passScratchPath({ artifactId, scratchRoot });
  return safeFs({
    execute: () => {
      mkdirSync(scratchRoot, { mode: DIR_MODE, recursive: true });
      mkdirSync(scratch, { mode: DIR_MODE, recursive: false });
      mkdirSync(passTempDirectory({ workingDirectory: scratch }), { mode: DIR_MODE, recursive: false });
      return scratch;
    },
    operation: "codex.mintPassScratch",
    path: scratch,
  });
}

/**
 * Remove the one scratch this pass was given, once its record is published.
 *
 * @param scratchRoot `<runtime>/cp`, the root the scratch was created under
 * @param artifactId the pass id whose record was just published
 * @param scratchPath the path {@link mintPassScratch} returned to THIS pass, never one rebuilt from the id
 * @returns the bytes the removal freed, or the typed refusal; a refusal before the removal leaves the scratch as it was
 */
export function reclaimPassScratch({
  scratchRoot,
  artifactId,
  scratchPath,
}: {
  scratchRoot: string;
  artifactId: string;
  scratchPath: string;
}): Result<{ readonly freedBytes: number }, HomeReclaimError> {
  const root = resolve(scratchRoot);
  const scratch = resolve(scratchPath);
  if (scratch !== passScratchPath({ artifactId, scratchRoot: root })) {
    return err(HomeReclaimErrors.passScratchNotReclaimable({ artifactId, reason: "workspace-mismatch" }));
  }
  for (const directory of [root, scratch]) {
    const real = rootIsRealDirectory({ absolute: directory });
    if (real.isErr()) {
      return err(real.error);
    }
  }
  const name = basename(scratch);
  const sized = sizeScratch({ absolute: root, relativePath: name });
  if (sized.isErr()) {
    return err(sized.error);
  }
  const removal = removeEntry({ relativePath: name, root });
  if (removal.isErr()) {
    return err(removal.error);
  }
  return ok({ freedBytes: sized.value.bytes });
}
