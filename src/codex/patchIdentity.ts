/**
 * The identity of a review diff's EDIT, with the base's own movement taken out: what the review cap compares to
 * tell a material rebase from a pure one (`./reviewPassCap.ts`).
 *
 * A review diff's `diffSha256` hashes its exact bytes, so a rebase that moves nothing in the branch's own edit
 * still changes it whenever the base moved a line near the edit: the hunk headers' line numbers and the context
 * lines are the BASE's, not the branch's. This hash keeps only what the branch wrote, so a pure rebase hashes
 * equal and a rebase that changed the edit — a hand-resolved conflict, an adaptation to the new base — does not.
 *
 * ## What one file section contributes
 *
 * - **Kept**: the path-bearing headers (`diff --git`, `---`, `+++`, `rename from`/`to`, `copy from`/`to`), the
 *   mode and type lines (`old mode`, `new mode`, `new file mode`, `deleted file mode`), the accepted binary
 *   deletion marker, and every added and removed line exactly, its `+`/`-` marker, whitespace and any `\r`
 *   included — a whitespace-only or line-ending change is a change to the edit.
 * - **Kept, attached**: `\ No newline at end of file` directly after a changed line, which is the difference
 *   between a file ending in a newline and one that does not.
 * - **Dropped**: `@@` hunk headers, context lines (and a no-newline marker after one), `index` object ids and
 *   similarity percentages — each is a property of the base or of rendering, never of the edit.
 * - Any other header line git prints is kept, so an unrecognised line can only make two diffs differ.
 *
 * File sections are sorted before hashing, so file order alone is no new identity; line order inside one file is
 * kept. Every token and section is length-prefixed, so no two different streams can concatenate to one.
 *
 * ## What it does not see
 *
 * One edit moved elsewhere in the same file, its own lines unchanged, hashes equal: location is exactly what this
 * drops. That refuses a third pass a genuinely relocated edit might have earned, which is the safe direction.
 *
 * Pure: the diff text in, a digest out.
 */

import { createHash } from "node:crypto";

import { isRecord } from "#lib/parsers.js";

import type { ReviewDiff } from "./gitDiff.js";

/** The header lines whose content is the base's or the renderer's, never the edit's. */
const DROPPED_HEADER = /^(?:index |similarity index |dissimilarity index )/;

/** A sha256 digest's shape. */
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Whether a value read off disk is a usable patch identity. A predicate takes its value positionally (TS1230).
 *
 * @returns true only for a lowercase 64-character hex digest
 */
export function isPatchIdentitySha256(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX.test(value);
}

/** A full git object id: SHA-1 (40 hex) or SHA-256 (64 hex). */
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * What one review row says about the diff it judged, for the cap to tell a material rebase from a pure one: the
 * merge base it was cut from, the head it was cut at, and its edit's identity.
 */
export interface ReviewedPatch {
  readonly baseSha: string;
  readonly headSha: string;
  readonly patchIdentitySha256: string;
}

/**
 * The reviewed patch a row carries, read through `unknown` because a pass record is shallow-decoded off disk. A row
 * written before the identity existed, or with any field that is not its shape, carries none — and so proves no
 * material rebase, never a guessed one.
 *
 * @param baseSha the row's recorded merge base
 * @param headSha the row's recorded head
 * @param patchIdentity the row's recorded edit identity
 * @returns all three, or `undefined` when any is absent or malformed
 */
export function reviewedPatchOf({
  baseSha,
  headSha,
  patchIdentity,
}: {
  baseSha: unknown;
  headSha: unknown;
  patchIdentity: unknown;
}): ReviewedPatch | undefined {
  if (typeof baseSha !== "string" || typeof headSha !== "string" || !isPatchIdentitySha256(patchIdentity)) {
    return undefined;
  }
  if (!OBJECT_ID.test(baseSha) || !OBJECT_ID.test(headSha)) {
    return undefined;
  }
  return { baseSha, headSha, patchIdentitySha256: patchIdentity };
}

/**
 * What a review request records about the diff it asks to be judged: its bytes, digest, merge base, head and
 * checkout, and the edit's patch identity, computed from the very text the review reads.
 *
 * @param diff the frozen review diff
 * @returns the fields a request carries for it
 */
export function recordedDiffFields({ diff }: { diff: ReviewDiff }): {
  readonly baseSha: string;
  readonly diffBytes: number;
  readonly diffSha256: string;
  readonly headSha: string;
  readonly patchIdentitySha256: string;
  readonly repoRoot: string;
} {
  return {
    baseSha: diff.baseSha,
    diffBytes: diff.bytes,
    diffSha256: diff.sha256,
    headSha: diff.headSha,
    patchIdentitySha256: patchIdentitySha256({ diffText: diff.text }),
    repoRoot: diff.repoRoot,
  };
}

/**
 * The reviewed patch a pass record's scope carries: a review scope's base, head and edit identity, read through
 * `unknown` because the ledger store never inspects a scope's fields.
 *
 * @param scope the record's scope, as read from disk
 * @returns its reviewed patch, or `undefined` for a plan scope or a review scope lacking any well-formed field
 */
export function reviewedPatchOfScope({ scope }: { scope: unknown }): ReviewedPatch | undefined {
  if (!isRecord(scope) || scope["mode"] !== "review") {
    return undefined;
  }
  return reviewedPatchOf({
    baseSha: scope["baseSha"],
    headSha: scope["headSha"],
    patchIdentity: scope["patchIdentitySha256"],
  });
}

/** The marker git prints after a line that has no trailing newline. */
const NO_NEWLINE = "\\ No newline at end of file";

/** One token, prefixed with its length so adjacent tokens can never be read as a different pair. */
function framed({ token }: { token: string }): string {
  return `${String(token.length)}:${token}`;
}

/** The kept tokens of one file section, header first, then the changed lines in order. */
function sectionTokens({ lines }: { lines: readonly string[] }): readonly string[] {
  const firstHunk = lines.findIndex((line) => line.startsWith("@@"));
  const headerEnd = firstHunk === -1 ? lines.length : firstHunk;
  const header = lines.slice(0, headerEnd).filter((line) => line.length > 0 && !DROPPED_HEADER.test(line));
  return [...header, ...changedLines({ lines: lines.slice(headerEnd) })];
}

/**
 * The `+`/`-` lines of a section's hunks in order, each followed by its no-newline marker when it has one. A hunk
 * header, a context line and a marker after a context line (the base's, not the edit's) are all dropped.
 */
function changedLines({ lines }: { lines: readonly string[] }): readonly string[] {
  const tokens: string[] = [];
  let previousWasChange = false;
  for (const line of lines) {
    const isChange = line.startsWith("+") || line.startsWith("-");
    if (isChange || (line === NO_NEWLINE && previousWasChange)) {
      tokens.push(line);
    }
    previousWasChange = isChange;
  }
  return tokens;
}

/**
 * Split a whole patch into its file sections, each starting at its `diff --git` line. Text before the first
 * header (there is none in a captured review diff) is its own section, so nothing is silently dropped.
 */
function fileSections({ diffText }: { diffText: string }): readonly (readonly string[])[] {
  const sections: string[][] = [];
  let current: string[] = [];
  for (const line of diffText.split("\n")) {
    if (line.startsWith("diff --git ") && current.length > 0) {
      sections.push(current);
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) {
    sections.push(current);
  }
  return sections;
}

/**
 * The sha256 of a review diff's edit with the base's own movement removed — equal across a pure rebase, different
 * when the edit itself changed. See the module header for exactly what is kept and dropped.
 *
 * @param diffText the whole captured review diff, as `codex review` and `review-fallback prepare` hash it
 * @returns the lowercase hex digest
 */
export function patchIdentitySha256({ diffText }: { diffText: string }): string {
  const records = fileSections({ diffText })
    .map((lines) =>
      sectionTokens({ lines })
        .map((token) => framed({ token }))
        .join(""),
    )
    .filter((record) => record.length > 0)
    .toSorted();
  const hash = createHash("sha256");
  for (const record of records) {
    hash.update(framed({ token: record }));
  }
  return hash.digest("hex");
}
