/**
 * The end of every pass: publish its record, then reclaim its own scratch workspace.
 *
 * In that order, because a scratch is spent only once its artifact exists: a publish that failed leaves the scratch
 * untouched, so the working tree of a pass whose answer was not kept is still there to inspect. So does a pass that
 * never got a scratch, since a directory under its name would then be another pass's. The scratch lives under the
 * home's runtime directory (`./passScratchStore.ts`), so a scratch left behind is removed by the next reboot at the
 * latest, and nothing about removing it is written into the home.
 *
 * The reclaim outcome sits beside the verdict and never inside it. The answer of record is the artifact, and
 * a scratch left behind is disk, not a wrong answer, so a reclaim failure changes neither the verdict,
 * `persistError` nor the exit code.
 */
import type { HomeReclaimError } from "../home/reclaim/errors.js";
import { type ArtifactLocation, writeCodexArtifact } from "./artifactStore.js";
import { liveOriginRepositoryField } from "./originBindingLive.js";
import { toArtifactRecord } from "./passRecord.js";
import { reclaimPassScratch } from "./passScratchStore.js";
import type { CodexArtifactRecord } from "./types.js";

/** What became of the pass's own scratch workspace once its artifact was written. */
export type ScratchReclaimOutcome =
  | { readonly kind: "reclaimed"; readonly freedBytes: number }
  | { readonly kind: "not-attempted"; readonly reason: "workspace-unavailable" | "artifact-not-persisted" }
  | { readonly kind: "failed"; readonly error: HomeReclaimError };

/** One completed pass: its record, and where the artifact landed (or why it could not be written). */
export interface CompletedPass {
  readonly record: CodexArtifactRecord;
  readonly location: ArtifactLocation | undefined;
  /** Present when the artifact could NOT be published — a known result that was not persisted. */
  readonly persistError: string | undefined;
  /** Whether the pass's own scratch was reclaimed after the artifact was written. */
  readonly scratchReclaim: ScratchReclaimOutcome;
  /**
   * The pool this pass's own pooled snapshot was leased from, absent on a fresh or live read. Held in memory for
   * this invocation only, as the authority `codex review` removes a description review's one-shot pool by, and
   * never written to the artifact record.
   */
  readonly snapshotPoolRoot?: string | undefined;
}

/**
 * Publish a pass's record, then reclaim the scratch workspace that pass was given.
 *
 * @param fields everything the record is built from, the scratch path the pass was given included
 * @param orchestrationRoot `$SLOPWEAVER_HOME/orchestration`, where the record is published
 * @param scratchRoot `<runtime>/cp`, the root the pass's scratch was created under
 * @returns the completed pass, carrying where its artifact landed and what became of its scratch
 */
export function persistPass({
  fields,
  orchestrationRoot,
  scratchRoot,
}: {
  fields: Omit<Parameters<typeof toArtifactRecord>[0], "originRepository">;
  orchestrationRoot: string;
  scratchRoot: string;
}): CompletedPass {
  // Read here, while the checkout exists: the one binding that re-proves this record once it is deleted.
  const record = toArtifactRecord({ ...fields, ...liveOriginRepositoryField({ repoRoot: fields.repoRoot }) });
  const written = writeCodexArtifact({ orchestrationRoot, record });
  if (written.isErr()) {
    return {
      location: undefined,
      persistError: written.error.message,
      record,
      scratchReclaim: { kind: "not-attempted", reason: "artifact-not-persisted" },
    };
  }
  return {
    location: written.value,
    persistError: undefined,
    record,
    scratchReclaim: reclaimOwnScratch({ artifactId: fields.artifactId, scratchRoot, workspace: fields.workspace }),
  };
}

/**
 * Reclaim the one workspace this pass was given, folding the result into an outcome that never throws.
 *
 * @param artifactId the pass id whose artifact was just published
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
