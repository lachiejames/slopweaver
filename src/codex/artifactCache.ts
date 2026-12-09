/**
 * Writing a pass's artifact where a session reads it: `<home cache>/codex-artifacts/<pass id>/artifact.md`, a
 * rendering of the pass's `codex_pass` row and never the record of it. The store is the authority, so this file can
 * be evicted, and `codex artifact <id>` writes it again from the row.
 *
 * The write is atomic and flushed (`writeFileAtomic`), so a path printed is a file that is whole, and the modes are
 * owner-only (`0700` directories, `0600` files) because an artifact holds a review of private source. A rewrite of
 * the same pass replaces the file whole, which is safe: the text is a pure rendering of an immutable row.
 */
import { join } from "node:path";

import type { IngestError } from "#lib/ingestError.js";
import type { Result } from "#lib/result.js";
import { safeFs } from "#lib/safeBoundary.js";
import { writeFileAtomic } from "#lib/writeAtomic.js";

import { type HomeCacheError, homeCachePaths } from "../homeCache.js";
import { isArtifactIdShape } from "./ledgerStore.js";

/** Where an artifact landed. */
export interface ArtifactLocation {
  /** The absolute path to the complete artifact. Its existence means the write finished. */
  readonly artifactPath: string;
  /** The pass's own directory under the artifact cache. */
  readonly runDir: string;
}

/**
 * The artifact cache of one home: `<home cache>/codex-artifacts`. Creates nothing.
 *
 * @param home the Slopweaver home
 * @returns the root, or why the home's cache directory is unavailable
 */
export function passArtifactRoot({ home }: { home: string }): Result<string, HomeCacheError> {
  return homeCachePaths({ home }).map((paths) => paths.codexArtifacts);
}

/**
 * Write one pass's artifact text into the artifact cache.
 *
 * @param artifactRoot `<home cache>/codex-artifacts`
 * @param artifactId the pass's id, a bare name and never a path
 * @param artifactText the artifact as the store holds it
 * @returns where it landed, or a typed io error
 */
export function materializeCodexArtifact({
  artifactRoot,
  artifactId,
  artifactText,
}: {
  artifactRoot: string;
  artifactId: string;
  artifactText: string;
}): Result<ArtifactLocation, IngestError> {
  const runDir = join(artifactRoot, artifactId);
  const artifactPath = join(runDir, "artifact.md");
  return safeFs({
    execute: (): ArtifactLocation => {
      if (!isArtifactIdShape({ artifactId })) {
        throw new Error(`refusing an artifact id that is not a bare name: ${artifactId}`);
      }
      writeFileAtomic({ contents: artifactText, dirMode: 0o700, fileMode: 0o600, path: artifactPath });
      return { artifactPath, runDir };
    },
    operation: "codex.materializeArtifact",
    path: artifactPath,
  });
}
