/**
 * The two bulk reads of the live copy (`liveSnapshotStore.ts` holds its layout and its one-manifest read): every held
 * manifest without hashing a body, for a live sync and the resync roster, and every held snapshot hashed whole, for
 * `refresh`.
 *
 * **A snapshot that does not stand refuses the whole live copy.** A manifest that will not read, a body missing,
 * resized or rehashed, or a directory naming another conversation is never passed over: that snapshot may be its
 * conversation's latest version, and passing it over would let an older export copy stand in for it. Every body is
 * hashed on every snapshot read, the cost of that refusal: there is no verified index here, unlike the export path's
 * (`heldVerification.ts`), because the ingest reads every body whole straight after anyway.
 *
 * **The owner's protect list is asked before anything is touched** (`../corpusAccessGuard.ts`). An entry covering the
 * snapshots directory, the live root or any parent refuses both bulk reads as `LIVE_SNAPSHOT_PROTECTED` before the
 * directory is even stat'ed, never as an empty live copy. An entry below it (one conversation's directory, its
 * manifest, or the body its manifest names) skips that conversation unopened and names it in `protectedSkipped`, so
 * one covered chat never refuses every reader of the rest. A skip is not a corruption: an unprotected snapshot that
 * does not stand still refuses the whole read.
 */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import {
  type CorpusWalkJudge,
  type OwnerProtectionResolver,
  type ProtectedSkip,
  protectedSkipLine,
} from "../bronzeProtection.js";
import { preflightCorpusAccesses } from "../corpusAccessGuard.js";
import { hashFile } from "./exportIntegrity.js";
import { CHATGPT_CONVERSATION_ID } from "./exportSchema.js";
import { type ChatgptSnapshotError, ChatgptSnapshotErrors } from "./liveSnapshotStore.errors.js";
import { conversationDir, type LiveSnapshotManifest, readManifestAt, snapshotsDir } from "./liveSnapshotStore.js";

/**
 * One held snapshot: its manifest, and the body file it names.
 *
 * @internal
 */
export interface HeldLiveSnapshot {
  readonly manifest: LiveSnapshotManifest;
  readonly file: string;
}

/** One conversation a bulk read left unopened because the owner's protect list covers it, or a file in it. */
export interface ProtectedLiveSnapshotSkip extends ProtectedSkip {
  /** The conversation whose directory, manifest or body the entry covers. */
  readonly conversationId: string;
}

/** Every held manifest by conversation id, and every conversation the protect list kept unopened. */
export interface HeldLiveManifestRead {
  readonly manifests: ReadonlyMap<string, LiveSnapshotManifest>;
  readonly protectedSkipped: readonly ProtectedLiveSnapshotSkip[];
}

/** Every held snapshot in conversation-id order, and every conversation the protect list kept unopened. */
export interface HeldLiveSnapshotRead {
  readonly snapshots: readonly HeldLiveSnapshot[];
  readonly protectedSkipped: readonly ProtectedLiveSnapshotSkip[];
}

/** Why one held conversation was not read whole: a fault, a directory holding no manifest yet, or a protect skip. */
type NotHeld = { problem: string } | { uncommitted: true } | { skipped: ProtectedLiveSnapshotSkip };

/**
 * The lines a caller prints for what a bulk read left unopened, worded as every other judged corpus walk words them.
 *
 * @param protectedSkipped what the read skipped
 * @returns one line per skipped conversation, naming the entry and never the conversation's contents
 */
export function liveSnapshotSkipWarnings({
  protectedSkipped,
}: {
  protectedSkipped: readonly ProtectedLiveSnapshotSkip[];
}): readonly string[] {
  return protectedSkipped.map(
    (skip) =>
      `NOT READ, protected by the owner's list: ChatGPT live conversation ${skip.conversationId} at ${protectedSkipLine({ skip })}`,
  );
}

/** The line naming why a path would not read. */
function wontRead({ path, error }: { path: string; error: unknown }): string {
  return `${path} will not read (${error instanceof Error ? error.message : String(error)})`;
}

/** Whether a path is a directory, genuinely absent, or neither — the line naming why, for the last. */
function directoryState({ path }: { path: string }): "directory" | "absent" | { problem: string } {
  try {
    return lstatSync(path).isDirectory() ? "directory" : { problem: `${path} is not a directory` };
  } catch (error: unknown) {
    if (isAbsentError({ error, path })) {
      return "absent";
    }
    return { problem: wontRead({ error, path }) };
  }
}

/**
 * Every conversation directory name under the live copy, sorted, with the judge every later step asks — empty only
 * when the live copy is genuinely not there. The protect list is asked FIRST, so a covered snapshots directory refuses
 * before it is stat'ed and never reads as absent. Anything else that stops the listing (a permission, a link, a file
 * where a directory belongs) refuses, since an unreadable live copy may hold any conversation's latest version.
 */
function heldNames({
  root,
  home,
  protection,
}: {
  root: string;
  home: string;
  protection: OwnerProtectionResolver | undefined;
}): Result<{ readonly names: readonly string[]; readonly walk: CorpusWalkJudge }, ChatgptSnapshotError> {
  const directory = snapshotsDir({ root });
  const judged = preflightCorpusAccesses({
    accesses: [
      { access: "list", path: directory },
      { access: "read", path: directory },
    ],
    home,
    operation: { target: "the ChatGPT live snapshots", verb: "read" },
    protection,
  });
  if (judged.isErr()) {
    return err(ChatgptSnapshotErrors.protectedPath({ lines: judged.error }));
  }
  const walk = judged.value;
  for (const path of [root, directory]) {
    const state = directoryState({ path });
    if (state === "absent") {
      return ok({ names: [], walk });
    }
    if (state !== "directory") {
      return err(ChatgptSnapshotErrors.unreadable({ problems: [state.problem], root }));
    }
  }
  try {
    return ok({ names: readdirSync(directory).toSorted(), walk });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return err(ChatgptSnapshotErrors.unreadable({ problems: [`${directory} will not list (${detail})`], root }));
  }
}

/**
 * The skip for a conversation when the protect list covers the first of `paths` it covers (its directory, or a file in
 * it), else `undefined`.
 */
function coveredSkip({
  walk,
  paths,
  conversationId,
}: {
  walk: CorpusWalkJudge;
  paths: readonly string[];
  conversationId: string;
}): { skipped: ProtectedLiveSnapshotSkip } | undefined {
  for (const path of paths) {
    const entry = walk.coverOf({ access: "read", path });
    if (entry !== undefined) {
      return { skipped: { conversationId, entry, path } };
    }
  }
  return undefined;
}

/**
 * Whether a conversation directory holds no manifest at all: what a write leaves when it dies after its body landed
 * and before the manifest naming it did. The manifest is what commits a snapshot, so such a directory holds no
 * snapshot. It reads as not held, the next live sync reads that chat again, and its write publishes over the residue.
 * Only genuine absence counts; a manifest that cannot be stat'ed for any other reason is a problem, not residue.
 */
function manifestAbsent({ path }: { path: string }): { absent: boolean } | { problem: string } {
  try {
    lstatSync(path);
  } catch (error: unknown) {
    if (isAbsentError({ error, path })) {
      return { absent: true };
    }
    return { problem: wontRead({ error, path }) };
  }
  return { absent: false };
}

/** Why a listed entry is not a conversation directory: misnamed, or with `checkDirectory`, not a directory. */
function entryProblem({
  directory,
  name,
  checkDirectory,
}: {
  directory: string;
  name: string;
  checkDirectory: boolean;
}): string | undefined {
  if (!CHATGPT_CONVERSATION_ID.test(name)) {
    return `${directory} is not named for a conversation`;
  }
  if (!checkDirectory) {
    return undefined;
  }
  const state = directoryState({ path: directory });
  if (state === "directory") {
    return undefined;
  }
  return state === "absent" ? `${directory} is not a directory` : state.problem;
}

/**
 * One held conversation's committed manifest, with the body file it names, every path judged before it is stat'ed or
 * opened: the directory and manifest first, the body once the manifest names it. `checkDirectory` also refuses a
 * conversation entry that is not a directory before its manifest is looked for.
 */
function committedManifest({
  root,
  name,
  walk,
  checkDirectory,
}: {
  root: string;
  name: string;
  walk: CorpusWalkJudge;
  checkDirectory: boolean;
}): { manifest: LiveSnapshotManifest; file: string } | NotHeld {
  const directory = conversationDir({ conversationId: name, root });
  const manifestPath = join(directory, "manifest.json");
  const coveredDirectory = coveredSkip({ conversationId: name, paths: [directory, manifestPath], walk });
  if (coveredDirectory !== undefined) {
    return coveredDirectory;
  }
  const entry = entryProblem({ checkDirectory, directory, name });
  if (entry !== undefined) {
    return { problem: entry };
  }
  const absent = manifestAbsent({ path: manifestPath });
  if ("problem" in absent) {
    return absent;
  }
  if (absent.absent) {
    return { uncommitted: true };
  }
  const read = readManifestAt({ path: manifestPath });
  if ("problem" in read) {
    return read;
  }
  if (read.manifest.conversationId !== name) {
    return { problem: `${directory}'s manifest names conversation ${read.manifest.conversationId}` };
  }
  const file = join(directory, `${read.manifest.bodyHash}.json`);
  const coveredBody = coveredSkip({ conversationId: name, paths: [file], walk });
  if (coveredBody !== undefined) {
    return coveredBody;
  }
  return { file, manifest: read.manifest };
}

/**
 * Why the body a manifest names does not stand: by a stat alone (a file of the size named), or with `hashed`, by its
 * whole bytes against the manifest's hash too.
 *
 * @returns the line naming the fault, or `undefined` when it stands
 */
function bodyProblem({
  file,
  manifest,
  hashed,
}: {
  file: string;
  manifest: LiveSnapshotManifest;
  hashed: boolean;
}): string | undefined {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) {
      return `${file} is not a file`;
    }
    if (!hashed) {
      return stat.size === manifest.bytes ? undefined : `${file} no longer holds the bytes its manifest names`;
    }
    const hash = createHash("sha256");
    const bytes = hashFile({ hash, path: file });
    const stands = bytes === manifest.bytes && hash.digest("hex") === manifest.bodyHash;
    return stands ? undefined : `${file} no longer holds the bytes its manifest names`;
  } catch {
    return `${file}, which its manifest names, will not read`;
  }
}

/** One held conversation read as far as `hashed` asks: its manifest and body file when it stands, else why not. */
function heldConversation({
  root,
  name,
  walk,
  hashed,
}: {
  root: string;
  name: string;
  walk: CorpusWalkJudge;
  hashed: boolean;
}): { manifest: LiveSnapshotManifest; file: string } | NotHeld {
  const committed = committedManifest({ checkDirectory: hashed, name, root, walk });
  if (!("manifest" in committed)) {
    return committed;
  }
  const problem = bodyProblem({ file: committed.file, hashed, manifest: committed.manifest });
  return problem === undefined ? committed : { problem };
}

/** Every held conversation read as far as `hashed` asks, with every skip and every fault, from the judged listing. */
function readHeld({
  root,
  home,
  protection,
  hashed,
}: {
  root: string;
  home: string;
  protection: OwnerProtectionResolver | undefined;
  hashed: boolean;
}): Result<
  { readonly held: readonly HeldLiveSnapshot[]; readonly protectedSkipped: readonly ProtectedLiveSnapshotSkip[] },
  ChatgptSnapshotError
> {
  const names = heldNames({ home, protection, root });
  if (names.isErr()) {
    return err(names.error);
  }
  const held: HeldLiveSnapshot[] = [];
  const protectedSkipped: ProtectedLiveSnapshotSkip[] = [];
  const problems: string[] = [];
  for (const name of names.value.names) {
    const one = heldConversation({ hashed, name, root, walk: names.value.walk });
    if ("problem" in one) {
      problems.push(one.problem);
    } else if ("skipped" in one) {
      protectedSkipped.push(one.skipped);
    } else if ("manifest" in one) {
      held.push({ file: one.file, manifest: one.manifest });
    }
  }
  if (problems.length > 0) {
    return err(ChatgptSnapshotErrors.unreadable({ problems, root }));
  }
  return ok({ held, protectedSkipped });
}

/**
 * Every held conversation's manifest, by conversation id, read without hashing any body: what a live sync weighs the
 * listing against, and what the resync roster reads. A manifest that does not read refuses, exactly as
 * {@link heldLiveSnapshots} would, and so does one whose body is missing, not a file, or not the size it names: a
 * manifest is never trusted as holding a chat its body does not. Only the hash goes unchecked here, so a body corrupted
 * at the same size passes this and is refused by {@link heldLiveSnapshots} when refresh reads it.
 *
 * The protect list is asked first: a covered root refuses as `LIVE_SNAPSHOT_PROTECTED`, and a covered conversation is
 * skipped unopened and named.
 *
 * @param root the live copy's root, `CorpusPaths.chatgptLive`
 * @param home the Slopweaver home whose protect registry applies, beside the account's own
 * @param protection an injected resolver, which a test supplies so it never reads the owner's own registry
 * @returns the manifests and the skips, empty when none is held, or the refusal naming every one that does not read
 */
export function heldLiveManifests({
  root,
  home,
  protection,
}: {
  root: string;
  home: string;
  protection: OwnerProtectionResolver | undefined;
}): Result<HeldLiveManifestRead, ChatgptSnapshotError> {
  return readHeld({ hashed: false, home, protection, root }).map(({ held, protectedSkipped }) => ({
    manifests: new Map(held.map((one) => [one.manifest.conversationId, one.manifest])),
    protectedSkipped,
  }));
}

/**
 * Every held snapshot, each checked against its manifest, in conversation-id order. The protect list is asked first:
 * a covered root refuses as `LIVE_SNAPSHOT_PROTECTED`, and a covered conversation is skipped unopened and named.
 *
 * @param root the live copy's root, `CorpusPaths.chatgptLive`
 * @param home the Slopweaver home whose protect registry applies, beside the account's own
 * @param protection an injected resolver, which a test supplies so it never reads the owner's own registry
 * @returns the snapshots and the skips, empty when none is held, or the refusal naming every one that does not stand
 */
export function heldLiveSnapshots({
  root,
  home,
  protection,
}: {
  root: string;
  home: string;
  protection: OwnerProtectionResolver | undefined;
}): Result<HeldLiveSnapshotRead, ChatgptSnapshotError> {
  return readHeld({ hashed: true, home, protection, root }).map(({ held, protectedSkipped }) => ({
    protectedSkipped,
    snapshots: held,
  }));
}
