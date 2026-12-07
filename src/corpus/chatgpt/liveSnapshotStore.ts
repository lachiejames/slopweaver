/**
 * The live copy of the owner's ChatGPT history on disk: one snapshot per conversation, each the whole conversation as
 * the web session answered it, held where `refresh` reads it beside every held export (`conversationInput.ts`).
 *
 * ```text
 * <CorpusPaths.chatgptLive>/snapshots/<conversation id>/
 *   manifest.json   which body is current, its size and hash, and the instants it was listed and read at
 *   <sha256>.json   the body: a JSON array of ONE conversation, so it reads through the export's own element reader
 * ```
 *
 * **The manifest is written last** (`liveSnapshotWrite.ts`, the one writer). A body is written whole under its own hash, then the manifest naming it replaces
 * the old one atomically, then the body it replaced is removed. A crash leaves at worst an unnamed body beside a
 * manifest still naming the previous one, which every read ignores, so a manifest never names half-written bytes. A
 * first write that dies before its manifest leaves a directory with no manifest at all: it holds no snapshot, reads
 * as not held, and the next live sync reads that chat again. Only a GENUINELY absent manifest reads that way.
 *
 * This module holds the layout and the one-manifest reads; the two bulk reads, which ask the owner's protect list
 * before touching anything, are `liveSnapshotHeld.ts`. {@link readLiveManifest} asks no protect list itself: its one
 * caller is the writer, after its own tree-write preflight on the conversation's directory.
 *
 * Not backed up: like the raw exports, the live copy sits outside the encrypted backup's file roots
 * (`store/backup/plan.ts`); the projected bronze it writes is backed up.
 */
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { parseSmallJson } from "./exportReceipts.js";
import { CHATGPT_CONVERSATION_ID } from "./exportSchema.js";
import { type ChatgptSnapshotError, ChatgptSnapshotErrors } from "./liveSnapshotStore.errors.js";

/** A manifest is a few hundred bytes; one past this is not one this writes. */
const MAX_MANIFEST_BYTES = 4096;

const SHA256_HEX = /^[0-9a-f]{64}$/;

const manifestSchema = z.strictObject({
  bodyHash: z.string().regex(SHA256_HEX),
  /** When the conversation last moved, as its own body says; `null` when it carries no instant. */
  bodyUpdatedIso: z.string().nullable(),
  bytes: z.number().int().nonnegative(),
  conversationId: z.string().regex(CHATGPT_CONVERSATION_ID),
  fetchedAtIso: z.string(),
  /** When the listing said the conversation last moved; `null` when it was read without one. */
  listedUpdatedIso: z.string().nullable(),
  schemaVersion: z.literal(1),
});

/** What one conversation's manifest records. */
export type LiveSnapshotManifest = z.infer<typeof manifestSchema>;

/**
 * Where every conversation's directory sits.
 *
 * @param root the live copy's root
 * @returns the directory holding one directory per conversation
 */
export function snapshotsDir({ root }: { root: string }): string {
  return join(root, "snapshots");
}

/**
 * One conversation's directory.
 *
 * @param root the live copy's root
 * @param conversationId whose directory
 * @returns the directory holding its manifest and body
 */
export function conversationDir({ root, conversationId }: { root: string; conversationId: string }): string {
  return join(snapshotsDir({ root }), conversationId);
}

/**
 * The manifest at a path, or the line saying why it does not stand. The caller has already judged the path against
 * the owner's protect list.
 *
 * @param path a conversation's manifest.json
 * @returns the parsed manifest, or the line naming why it is not one this writes
 */
export function readManifestAt({ path }: { path: string }): { manifest: LiveSnapshotManifest } | { problem: string } {
  let text: string;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) {
      return { problem: `${path} is not a manifest this writes` };
    }
    text = readFileSync(path, "utf8");
  } catch (error: unknown) {
    return { problem: `${path} will not read (${error instanceof Error ? error.message : String(error)})` };
  }
  const parsed = manifestSchema.safeParse(parseSmallJson({ text }));
  if (!parsed.success) {
    return { problem: `${path} is not a manifest this writes` };
  }
  return { manifest: parsed.data };
}

/**
 * One conversation's current manifest, so the writer can tell what it replaces.
 *
 * @param root the live copy's root, `CorpusPaths.chatgptLive`
 * @param conversationId whose snapshot to look up
 * @returns the manifest, `undefined` when none is held, or the refusal when one is held and does not read
 */
export function readLiveManifest({
  root,
  conversationId,
}: {
  root: string;
  conversationId: string;
}): Result<LiveSnapshotManifest | undefined, ChatgptSnapshotError> {
  const path = join(conversationDir({ conversationId, root }), "manifest.json");
  try {
    lstatSync(path);
  } catch (error: unknown) {
    if (isAbsentError({ error, path })) {
      return ok(undefined);
    }
    const detail = error instanceof Error ? error.message : String(error);
    return err(ChatgptSnapshotErrors.unreadable({ problems: [`${path} will not read (${detail})`], root }));
  }
  const read = readManifestAt({ path });
  if ("problem" in read) {
    return err(ChatgptSnapshotErrors.unreadable({ problems: [read.problem], root }));
  }
  return ok(read.manifest);
}
