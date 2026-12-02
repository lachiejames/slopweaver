/**
 * The identity of the evidence a description review read — pure.
 *
 * A packet commits each file the author cites (`github pr review-prepare --evidence`, the fleet-finding record first)
 * under `evidence/NN-<name>`, and check 2 of the review asks whether an act credited to the owner has a record there.
 * Before manifest schema 3 nothing bound those files, so a packet whose only change was a new evidence file had the
 * same manifest digest as the one before it: `review-prepare` refused it as already reviewed, and a unit carry read
 * the earlier review as one over the same evidence.
 *
 * The digest is over the packet PATH and bytes of each file, in commit order, so the name the reviewer sees is bound
 * as well as the contents, and {@link packetEvidencePaths} is the one place both the digest and the packet writer get
 * those paths from. Only cited evidence is bound: `evidence/pull-request-comments.json` is bound already as
 * `existingCommentsSha256`, and `evidence/.kept` is framing.
 */
import { basename } from "node:path";

import { stableStringify } from "#lib/stableStringify.js";

import { textSha256 } from "./descriptionReview.js";
import type { DescriptionWriteManifest, EvidenceBoundManifest } from "./descriptionReviewTypes.js";

/** One cited evidence file, by the name the author gave it and its exact text. */
export interface CitedEvidence {
  readonly name: string;
  readonly contents: string;
}

/**
 * A packet file name with anything path-like flattened and a two-digit order prefix.
 *
 * @param index the file's zero-based position in its directory
 * @param name the name the caller gave, possibly a path
 * @returns `NN-<flattened name>`
 */
export function numberedPacketName({ index, name }: { index: number; name: string }): string {
  return `${String(index + 1).padStart(2, "0")}-${basename(name).replace(/[^A-Za-z0-9._-]/g, "-")}`;
}

/**
 * Every cited evidence file at the packet path it is committed under, in commit order.
 *
 * @param evidence the cited files, the fleet-finding record first when there is one
 * @returns one `{ path, contents }` per file, its path `evidence/NN-<name>`
 */
export function packetEvidencePaths({
  evidence,
}: {
  evidence: readonly CitedEvidence[];
}): readonly { readonly path: string; readonly contents: string }[] {
  return evidence.map((one, index) => ({
    contents: one.contents,
    path: `evidence/${numberedPacketName({ index, name: one.name })}`,
  }));
}

/**
 * The digest a manifest binds the cited evidence by: sha256 over each file's packet path and the sha256 of its bytes,
 * in commit order. No evidence hashes too, so a packet citing nothing is bound to citing nothing.
 *
 * @param evidence the cited files, in the order the packet commits them
 * @returns the lowercase hex digest
 */
export function evidenceSha256Of({ evidence }: { evidence: readonly CitedEvidence[] }): string {
  const entries = packetEvidencePaths({ evidence }).map((file) => [file.path, textSha256({ text: file.contents })]);
  return textSha256({ text: stableStringify({ value: entries }) });
}

/**
 * The manifest a packet is prepared and its review recorded under: what the write sends, plus the evidence cited.
 *
 * @param writeManifest the evidence-free manifest `descriptionManifestFor` built
 * @param evidence the cited files, in the order the packet commits them
 * @returns the schema-3 manifest
 */
export function evidenceBoundManifest({
  writeManifest,
  evidence,
}: {
  writeManifest: DescriptionWriteManifest;
  evidence: readonly CitedEvidence[];
}): EvidenceBoundManifest {
  return { ...writeManifest, evidenceSha256: evidenceSha256Of({ evidence }), schemaVersion: 3 };
}
