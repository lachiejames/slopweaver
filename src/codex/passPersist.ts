/**
 * The end of every pass: publish its record into the store, reclaim its own scratch workspace, then write its
 * artifact into the home cache for a session to read.
 *
 * In that order, because each step needs the one before it. A scratch is spent only once the pass is kept: a publish
 * that failed leaves the scratch untouched, so the working tree of a pass whose answer was not kept is still there to
 * inspect. So does a pass that never got a scratch, since a directory under its name would then be another pass's.
 * The scratch lives under the home's runtime directory (`./passScratchStore.ts`), so a scratch left behind is removed
 * by the next reboot at the latest, and nothing about removing it is written into the home.
 *
 * The `codex_pass` row is the record of the pass (`./passStorePort.ts`); the artifact file is a rendering of it
 * (`./artifactCache.ts`). So a cache write that fails after the store accepted the pass is NOT a lost answer and is
 * never reported as one: `cacheError` names it apart from `persistError`, and `codex artifact <id>` writes the file
 * again from the row.
 *
 * The reclaim outcome sits beside the verdict and never inside it. A scratch left behind is disk, not a wrong
 * answer, so a reclaim failure changes neither the verdict, `persistError` nor the exit code.
 */
import type { HomeReclaimError } from "../home/reclaim/errors.js";
import { type ArtifactLocation, materializeCodexArtifact } from "./artifactCache.js";
import { liveOriginRepositoryField } from "./originBindingLive.js";
import type { CodexPassPort } from "./passPort.js";
import { toArtifactRecord } from "./passRecord.js";
import { reclaimPassScratch } from "./passScratchStore.js";
import type { CodexArtifactRecord } from "./types.js";

/** What became of the pass's own scratch workspace once its record was published. */
export type ScratchReclaimOutcome =
  | { readonly kind: "reclaimed"; readonly freedBytes: number }
  | { readonly kind: "not-attempted"; readonly reason: "workspace-unavailable" | "artifact-not-persisted" }
  | { readonly kind: "failed"; readonly error: HomeReclaimError };

/** Where a finished pass is kept: the store it is published to, and the cache its artifact is written into. */
export interface PassPublication {
  /** The Slopweaver home whose store keeps the pass. */
  readonly home: string;
  /** The pass register. */
  readonly passPort: CodexPassPort;
  /** `<home cache>/codex-artifacts`, where the artifact a session reads is written. */
  readonly artifactRoot: string;
}

/** One completed pass: its record, and where the artifact landed (or why it could not be kept or written). */
export interface CompletedPass {
  readonly record: CodexArtifactRecord;
  readonly location: ArtifactLocation | undefined;
  /** Present when the pass could NOT be published — a known result that was not kept. */
  readonly persistError: string | undefined;
  /** Present when the pass WAS published but its artifact file could not be written; the row still holds it. */
  readonly cacheError: string | undefined;
  /** Whether the pass's own scratch was reclaimed after the pass was published. */
  readonly scratchReclaim: ScratchReclaimOutcome;
  /**
   * The pool this pass's own pooled snapshot was leased from, absent on a fresh or live read. Held in memory for
   * this invocation only, as the authority `codex review` removes a description review's one-shot pool by, and
   * never written to the artifact record.
   */
  readonly snapshotPoolRoot?: string | undefined;
}

/**
 * Publish a pass's record, reclaim the scratch workspace that pass was given, then write its artifact file.
 *
 * @param fields everything the record is built from, the scratch path the pass was given included
 * @param publication the store the pass is published to and the cache its artifact is written into
 * @param scratchRoot `<runtime>/cp`, the root the pass's scratch was created under
 * @returns the completed pass, carrying where its artifact landed and what became of its scratch
 */
export async function persistPass({
  fields,
  publication,
  scratchRoot,
}: {
  fields: Omit<Parameters<typeof toArtifactRecord>[0], "originRepository">;
  publication: PassPublication;
  scratchRoot: string;
}): Promise<CompletedPass> {
  // Read here, while the checkout exists: the one binding that re-proves this record once it is deleted.
  const record = toArtifactRecord({ ...fields, ...liveOriginRepositoryField({ repoRoot: fields.repoRoot }) });
  const published = await publication.passPort.publish({ home: publication.home, record });
  if (published.isErr()) {
    return {
      cacheError: undefined,
      location: undefined,
      persistError: published.error.message,
      record,
      scratchReclaim: { kind: "not-attempted", reason: "artifact-not-persisted" },
    };
  }
  const scratchReclaim = reclaimOwnScratch({ artifactId: fields.artifactId, scratchRoot, workspace: fields.workspace });
  const written = materializeCodexArtifact({
    artifactId: record.artifactId,
    artifactRoot: publication.artifactRoot,
    artifactText: published.value.artifactText,
  });
  if (written.isErr()) {
    return { cacheError: written.error.message, location: undefined, persistError: undefined, record, scratchReclaim };
  }
  return { cacheError: undefined, location: written.value, persistError: undefined, record, scratchReclaim };
}

/**
 * Reclaim the one workspace this pass was given, folding the result into an outcome that never throws.
 *
 * @param artifactId the pass id whose record was just published
 * @param scratchRoot the root the scratch was created under
 * @param workspace the scratch path `mintPassScratch` returned to this pass, or null when it had none
 * @returns reclaimed with the bytes freed, not-attempted with why, or failed with the typed error
 */
function reclaimOwnScratch({
  artifactId,
  scratchRoot,
  workspace,
}: {
  artifactId: string;
  scratchRoot: string;
  workspace: string | null;
}): ScratchReclaimOutcome {
  if (workspace === null) {
    return { kind: "not-attempted", reason: "workspace-unavailable" };
  }
  const reclaimed = reclaimPassScratch({ artifactId, scratchPath: workspace, scratchRoot });
  if (reclaimed.isErr()) {
    return { error: reclaimed.error, kind: "failed" };
  }
  return { freedBytes: reclaimed.value.freedBytes, kind: "reclaimed" };
}
