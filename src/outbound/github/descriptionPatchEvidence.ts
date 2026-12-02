/**
 * Whether two readings of a change set make the same edit, so a rebase that moved the base under a changed file does
 * not void a description review of it — pure.
 *
 * Why it exists: the change digest (`./descriptionChangeDigest.ts`) binds each changed path's base-side blob, so a
 * rebase onto a base that edited ANY changed file, even a line far from the edit, moves the digest. Every unit carry
 * and every whole-description carry keyed on that digest then found no source, and a pull request on a busy base was
 * reviewed from scratch after every rebase, the edit itself byte-identical. The real-git witness, a base editing
 * another line of a file the change set also edits, is
 * `src/__tests__/subprocess/outbound/github/descriptionReviewRebaseCarry.test.ts`.
 *
 * What it compares: the patch's identity (`../../codex/patchIdentity.ts`, the file headers and the `+`/`-` lines, with
 * hunk positions, context and blob indexes dropped), so the base's own movement is removed and the edit is not; the
 * set of paths, each with its status and both modes; and the binary paths. Patch text says nothing about a binary
 * file's bytes, so every entry that is not an ordinary text edit (a binary, an add, a delete, a type or mode-only
 * change, a submodule pointer) must also keep its exact new blob, and so must a text edit whose base-side blob did not
 * move, since then the same `+`/`-` lines can only have landed somewhere else. A binary marker this module cannot place on a delta
 * path (a quoted path is one) binds every path's new blob instead, failing closed without refusing the record.
 *
 * The residue, stated: an edit whose `+`/`-` lines are unchanged while the context the base moved around them changes
 * what they mean is read as the same edit. That is the patch identity's own blind spot, which the Codex
 * material-rebase rule already accepts.
 */
import { err, ok, type Result } from "#lib/result.js";

import { binaryPathsIn } from "../../codex/diff.js";
import { patchIdentitySha256 } from "../../codex/patchIdentity.js";
import type { TreeDeltaEntry } from "./descriptionChangeDigest.js";

/** What a reviewed patch is remembered by: its identity, and which of its paths are binary. */
export interface DescriptionPatchEvidence {
  /** sha256 of the patch with the base's movement removed (`patchIdentitySha256`). */
  readonly patchIdentitySha256: string;
  /** The delta paths whose content the patch omits, sorted; every path when a binary marker could not be placed. */
  readonly binaryPaths: readonly string[];
}

/** One reading of a change set: its tree delta and the evidence of its patch. */
export interface DescriptionPatchReading {
  readonly entries: readonly TreeDeltaEntry[];
  readonly patch: DescriptionPatchEvidence;
}

/** The same edit, with the paths whose blobs the base moved; or a different one, with every reason. */
export type DescriptionPatchComparison =
  | { readonly kind: "same"; readonly movedPaths: readonly string[] }
  | { readonly kind: "different"; readonly reasons: readonly string[] };

/** A patch and a tree delta that cannot be one change set: one names files and the other touches none. */
export interface PatchDeltaMismatchError {
  readonly code: "PATCH_DELTA_MISMATCH";
  readonly message: string;
}

/** Why a patch leaves no evidence. */
export type DescriptionPatchEvidenceError = PatchDeltaMismatchError;

/** The one factory for {@link DescriptionPatchEvidenceError}. */
export const DescriptionPatchEvidenceErrors = {
  patchDeltaMismatch: ({
    patchNamesFiles,
    deltaPathCount,
  }: {
    patchNamesFiles: boolean;
    deltaPathCount: number;
  }): PatchDeltaMismatchError => ({
    code: "PATCH_DELTA_MISMATCH",
    message: `the patch ${patchNamesFiles ? "names files" : "names no file"} while the tree delta touches ${String(deltaPathCount)} path(s)`,
  }),
} as const;

/** The submodule pointer mode, whose blob id is a commit the patch names only as a pointer. */
const GITLINK_MODE = "160000";

/** Paths in byte order, as the change digest sorts them. */
function sortedPaths({ paths }: { paths: Iterable<string> }): readonly string[] {
  return [...paths].toSorted((left, right) => (left < right ? -1 : Number(left > right)));
}

/**
 * The evidence a patch leaves for a later comparison: its identity, and the delta paths it carries as binary.
 *
 * @param patch the change set's patch text, exactly as the packet holds it
 * @param entries the tree delta the same change set reads as
 * @returns the evidence, or why the patch and the delta cannot be the same change set
 */
export function descriptionPatchEvidenceOf({
  patch,
  entries,
}: {
  patch: string;
  entries: readonly TreeDeltaEntry[];
}): Result<DescriptionPatchEvidence, DescriptionPatchEvidenceError> {
  const patchNamesFiles = patch.split("\n").some((line) => line.startsWith("diff --git "));
  if (patchNamesFiles !== entries.length > 0) {
    return err(DescriptionPatchEvidenceErrors.patchDeltaMismatch({ deltaPathCount: entries.length, patchNamesFiles }));
  }
  const deltaPaths = new Set(entries.map((entry) => entry.path));
  const marked = binaryPathsIn({ diff: patch });
  const placed = marked.every((path) => deltaPaths.has(path));
  return ok({
    binaryPaths: sortedPaths({ paths: placed ? marked : deltaPaths }),
    patchIdentitySha256: patchIdentitySha256({ diffText: patch }),
  });
}

/**
 * Whether the patch carries an entry's whole content, so a moved new blob is the base's movement rather than the
 * edit's: a text modification changing content, never a binary, and never a submodule pointer.
 */
function isTextEdit({ entry, binary }: { entry: TreeDeltaEntry; binary: ReadonlySet<string> }): boolean {
  return (
    entry.status === "M" &&
    entry.oldBlob !== entry.newBlob &&
    !binary.has(entry.path) &&
    entry.oldMode !== GITLINK_MODE &&
    entry.newMode !== GITLINK_MODE
  );
}

/** The reasons one path both readings touch is not the same edit; empty when it is. */
function pathReasons({
  reviewed,
  current,
  binary,
}: {
  reviewed: TreeDeltaEntry;
  current: TreeDeltaEntry;
  binary: ReadonlySet<string>;
}): readonly string[] {
  if (
    reviewed.status !== current.status ||
    reviewed.oldMode !== current.oldMode ||
    reviewed.newMode !== current.newMode
  ) {
    return [`${current.path}'s status or mode moved`];
  }
  if (reviewed.newBlob === current.newBlob) {
    return [];
  }
  const textEdit = isTextEdit({ binary, entry: reviewed }) && isTextEdit({ binary, entry: current });
  if (!textEdit) {
    return [`${current.path} is not a text edit the patch carries whole, and its content moved`];
  }
  if (reviewed.oldBlob === current.oldBlob) {
    return [`${current.path}'s base did not move, and its content did`];
  }
  return [];
}

/**
 * Compare a reviewed change set with the current one: the same edit when the patch identity, the path set, each
 * path's status and modes, the binary paths and every non-text entry's new blob all match.
 *
 * @param reviewed the change set an earlier review read, with its patch evidence
 * @param current the change set the write or the fresh review reads now
 * @returns same, naming every path whose blobs moved under the edit; or different, with every reason found
 */
export function compareDescriptionPatches({
  reviewed,
  current,
}: {
  reviewed: DescriptionPatchReading;
  current: DescriptionPatchReading;
}): DescriptionPatchComparison {
  const before = new Map(reviewed.entries.map((entry) => [entry.path, entry]));
  const after = new Map(current.entries.map((entry) => [entry.path, entry]));
  const reasons: string[] = [];
  if (reviewed.patch.patchIdentitySha256 !== current.patch.patchIdentitySha256) {
    reasons.push("the change set's own edit differs from the reviewed one");
  }
  if (reviewed.patch.binaryPaths.join("\n") !== current.patch.binaryPaths.join("\n")) {
    reasons.push("the change set's binary paths differ from the reviewed ones");
  }
  for (const path of sortedPaths({ paths: after.keys() }).filter((one) => !before.has(one))) {
    reasons.push(`the change set now also touches ${path}`);
  }
  for (const path of sortedPaths({ paths: before.keys() }).filter((one) => !after.has(one))) {
    reasons.push(`the change set no longer touches ${path}`);
  }
  const binary = new Set([...reviewed.patch.binaryPaths, ...current.patch.binaryPaths]);
  const movedPaths: string[] = [];
  for (const path of sortedPaths({ paths: after.keys() })) {
    const was = before.get(path);
    const now = after.get(path)!;
    if (was === undefined) {
      continue;
    }
    reasons.push(...pathReasons({ binary, current: now, reviewed: was }));
    if (was.oldBlob !== now.oldBlob || was.newBlob !== now.newBlob) {
      movedPaths.push(path);
    }
  }
  return reasons.length === 0 ? { kind: "same", movedPaths } : { kind: "different", reasons };
}
