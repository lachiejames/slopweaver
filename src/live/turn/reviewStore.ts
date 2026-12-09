/**
 * Where one ask's review lives — the record, the packet and every verdict as store rows (`./reviewPort.ts`), keyed
 * exactly like `./dispatchStore.ts`, so an ask's worker, its dispatch record and its review all answer to one name —
 * and the one place a reviewer's own file meets them: the per-ask DROP (`./turnDrop.ts`).
 *
 * ## The drop, and why the verdict still starts as a file
 *
 * A reviewer is a model session told "write your verdict JSON to <path>" and it writes with its own Write tool, so no
 * port can capture the write. The path it is told is `<runtime>/turn-drops/<askKey>/verdict.json`, and the packet it
 * reads is materialised beside it. Every reader INGESTS a waiting drop first ({@link ingestWaitingVerdict}): the file
 * is claimed off the path by one atomic rename, its bytes become the `<askKey>/verdict.json` row, and the claim is
 * removed. A reviewer rewriting its verdict rewrites the row the same way. Only then is the row judged.
 *
 * ## Why re-opening a review ARCHIVES the verdict it is replacing
 *
 * The verdict name is fixed per ask, so a second round inherits the first round's `verdict.json`. Measured live: on
 * one ask that file outlived its reviewer by an hour, and every `--poll` in between read it, classified the review as
 * finished and CLOSED the reviewer that was mid-verdict — eight reviewer workspaces on one ask and four more the next
 * hour. So a re-open moves the superseded row to `verdict-superseded-<reviewer>-<when>.json` BEFORE the new record can
 * be read: an insert that refuses a taken name (numbering past it as the hard link did) and a compare-and-delete of
 * the current row at the revision just read. Moved, never deleted: a verdict is the only record of what a reviewer
 * found.
 */
import { randomUUID } from "node:crypto";
import { linkSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { nonBlockingFileBytes } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { parseReviewVerdictText } from "../../admit/reviewVerdictFile.js";
import type { AskIdentity } from "../ask/identity.js";
import { type AnswerChange, structuralChanges } from "./answerChange.js";
import { CURRENT_VERDICT_FILE } from "./checkpoint.js";
import type { ReviewRecord } from "./review.js";
import { type VerdictFileRead, verdictSpeaksForReviewer } from "./reviewPoll.js";
import type { ReviewPort } from "./reviewPort.js";
import { materialiseInDrop, turnDropDir } from "./turnDrop.js";
import { type TurnRecordError, TurnRecordErrors } from "./turnRecordErrors.js";
import { askKeyOf, unparseableImportReason } from "./turnRecordStore.js";

/** The turn records a review reads and writes through. */
export interface ReviewStores {
  readonly reviews: ReviewPort;
}

/** The two working files one review's drop holds, and the directory they sit in. */
export interface ReviewPaths {
  readonly dir: string;
  readonly packet: string;
  readonly verdict: string;
}

/** How many numbered names an archive tries before it refuses: a bound, never a loop forever. */
const ARCHIVE_NAME_ATTEMPTS = 50;

/** The packet's basename in the drop. */
const PACKET_FILE = "packet.md";

/** Reduce a token to what a file name can carry without quoting, collapsing every run of other characters. */
function fileSafe({ text }: { text: string }): string {
  const safe = text.replace(/[^A-Za-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "");
  return safe.length === 0 ? "unknown" : safe;
}

/**
 * The name a superseded verdict is archived under when a new review round opens over it —
 * `verdict-superseded-<reviewer>-<when>.json`, the standing convention. Both halves name the round being DISPLACED,
 * and they are recorded values rather than a clock read, so the same re-open always produces the same name.
 *
 * @param reviewer the outgoing reviewer's workspace id, or any short token identifying it
 * @param spawnedAt the ISO instant the outgoing reviewer was spawned
 * @returns the archive's name
 */
export function supersededVerdictName({ reviewer, spawnedAt }: { reviewer: string; spawnedAt: string }): string {
  return `verdict-superseded-${fileSafe({ text: reviewer })}-${fileSafe({ text: spawnedAt })}.json`;
}

/**
 * The name one round's reviewed answer is snapshotted under, by its own digest. Content-addressed: the verdict names
 * the digest it bound itself to, so a later round looks the exact answer up rather than trusting an ordering.
 *
 * @param digest the `sha256:<hex>` digest of the parsed answer
 * @returns the snapshot's name
 */
export function reviewedAnswerFileName({ digest }: { digest: string }): string {
  return `answer-reviewed-${fileSafe({ text: digest })}.json`;
}

/**
 * The drop paths one ask's review uses — what a reviewer is told to read and write.
 *
 * @param askIdentity the exact ask
 * @param home the resolved state home
 * @returns every path, absolute, or why the runtime directory is unavailable
 */
export function reviewPaths({
  askIdentity,
  home,
}: {
  askIdentity: AskIdentity;
  home: string;
}): Result<ReviewPaths, TurnRecordError> {
  return turnDropDir({ home, identity: askIdentity }).map((dir) => ({
    dir,
    packet: join(dir, PACKET_FILE),
    verdict: join(dir, CURRENT_VERDICT_FILE),
  }));
}

/** The `code` a Node filesystem error carries, or `undefined` when the throw was not one. */
function errnoOf({ cause }: { cause: unknown }): string | undefined {
  if (cause instanceof Error && "code" in cause && typeof cause.code === "string") {
    return cause.code;
  }
  return undefined;
}

/**
 * Take the file at the drop's verdict path OFF that path in one atomic rename, so what is ingested is exactly the file
 * that was moved. A rename moves a NAME, so a writer still holding the file open writes into the claimed inode; the
 * claim is read after the rename, and a write that lands later still reaches the drop path for the next ingest.
 *
 * @param paths the drop's directory and verdict path
 * @returns the claim path now holding the file, or `undefined` when nothing was waiting
 */
export function claimVerdictFile({ paths }: { paths: Pick<ReviewPaths, "dir" | "verdict"> }): string | undefined {
  const claimed = join(paths.dir, `verdict-claim-${String(process.pid)}-${randomUUID()}.json`);
  try {
    renameSync(paths.verdict, claimed);
  } catch (cause) {
    if (errnoOf({ cause }) === "ENOENT") {
      return undefined;
    }
    throw cause;
  }
  return claimed;
}

/**
 * Put a claimed file back at the drop's verdict path — never over a file that landed there since the claim.
 *
 * @param claimed the claim path {@link claimVerdictFile} returned
 * @param paths the drop's verdict path
 * @returns `restored`, or `path-taken` when another file holds the path (both are then left where they are)
 */
export function restoreClaimedVerdict({
  claimed,
  paths,
}: {
  claimed: string;
  paths: Pick<ReviewPaths, "verdict">;
}): "restored" | "path-taken" {
  try {
    linkSync(claimed, paths.verdict);
  } catch (cause) {
    if (errnoOf({ cause }) === "EEXIST") {
      return "path-taken";
    }
    throw cause;
  }
  unlinkSync(claimed);
  return "restored";
}

/**
 * Ingest whatever verdict a reviewer left in the ask's drop: claim it, store its bytes as the `verdict.json` row, then
 * remove the claim. A store that refuses puts the claim back for the next reader.
 *
 * @param home the state home
 * @param turnRecords the review port
 * @returns whether a verdict was ingested, or the refusal
 */
export async function ingestWaitingVerdict({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: ReviewStores;
}): Promise<Result<boolean, TurnRecordError>> {
  const paths = reviewPaths({ askIdentity, home });
  if (paths.isErr()) {
    return err(paths.error);
  }
  let claimed: string | undefined;
  let text: string;
  try {
    claimed = claimVerdictFile({ paths: paths.value });
    if (claimed === undefined) {
      return ok(false);
    }
    text = nonBlockingFileBytes({ path: claimed }).toString("utf8");
  } catch (error) {
    return err(
      TurnRecordErrors.dropUnavailable({ reason: `the waiting verdict would not read: ${errorMessage({ error })}` }),
    );
  }
  const stored = await turnRecords.reviews.putVerdict({
    askKey: askKeyOf({ identity: askIdentity }),
    fileName: CURRENT_VERDICT_FILE,
    home,
    text,
  });
  if (stored.isErr()) {
    restoreClaimedVerdict({ claimed, paths: paths.value });
    return err(stored.error);
  }
  try {
    unlinkSync(claimed);
  } catch {
    // The bytes are stored; a claim name that would not go is clutter no reader opens (only `verdict.json` is ingested).
  }
  return ok(true);
}

/**
 * Store a stored verdict under a free `verdict-superseded-` name, leaving the current row in place — the first half
 * of a move, so a caller that owes a record for the archive can write it before the current row is dropped.
 *
 * @param home the state home
 * @param text the verdict's bytes
 * @param reviewer the token naming whoever WROTE the verdict — never the round displacing it
 * @param spawnedAt the instant the archived round is ordered by in `./checkpoint.ts`
 * @param turnRecords the review port
 * @returns the archive's name, or the refusal
 */
export async function linkVerdictArchive({
  askKey,
  home,
  text,
  reviewer,
  spawnedAt,
  turnRecords,
}: {
  askKey: string;
  home: string;
  text: string;
  reviewer: string;
  spawnedAt: string;
  turnRecords: ReviewStores;
}): Promise<Result<string, TurnRecordError>> {
  for (let attempt = 1; attempt <= ARCHIVE_NAME_ATTEMPTS; attempt += 1) {
    const token = attempt === 1 ? reviewer : `${reviewer}-${String(attempt)}`;
    const fileName = supersededVerdictName({ reviewer: token, spawnedAt });
    const inserted = await turnRecords.reviews.insertVerdict({ askKey, fileName, home, text });
    if (inserted.isOk()) {
      return ok(fileName);
    }
    if (inserted.error.code !== "TURN_RECORD_ALREADY_EXISTS") {
      return err(inserted.error);
    }
  }
  return err(
    TurnRecordErrors.invalid({
      detail: `${String(ARCHIVE_NAME_ATTEMPTS)} archive names for ${reviewer} at ${spawnedAt} are already taken`,
      key: `${askKey}/${CURRENT_VERDICT_FILE}`,
      register: "slack-review-verdicts",
    }),
  );
}

/**
 * Move the ask's current verdict row to an archive name — insert under a free name, then compare-and-delete the
 * current row at the revision read. A no-op when no verdict stands.
 *
 * @param home the state home
 * @param reviewer the outgoing reviewer's token
 * @param spawnedAt the outgoing round's spawn instant
 * @param turnRecords the review port
 * @returns the archive's name, `undefined` when there was nothing to move, or the refusal
 */
export async function archiveVerdictFile({
  askIdentity,
  home,
  reviewer,
  spawnedAt,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  reviewer: string;
  spawnedAt: string;
  turnRecords: ReviewStores;
}): Promise<Result<string | undefined, TurnRecordError>> {
  const askKey = askKeyOf({ identity: askIdentity });
  const current = await turnRecords.reviews.readVerdict({ askKey, fileName: CURRENT_VERDICT_FILE, home });
  if (current.isErr() || current.value === undefined) {
    return current.map(() => undefined);
  }
  const standing = current.value;
  const archived = await linkVerdictArchive({
    askKey,
    home,
    reviewer,
    spawnedAt,
    text: standing.document,
    turnRecords,
  });
  if (archived.isErr()) {
    return err(archived.error);
  }
  const dropped = await turnRecords.reviews.deleteVerdict({
    askKey,
    expectedRevision: standing.revision,
    fileName: CURRENT_VERDICT_FILE,
    home,
  });
  return dropped.map(() => archived.value);
}

/**
 * Move a previous round's verdict out of the current name, so the incoming reviewer starts against no verdict at all:
 * ingest a waiting drop first, then archive under the still-standing record's reviewer and spawn instant. A no-op
 * when there is nothing to move. `turn review` calls it BEFORE it spawns as well as through {@link writeReview}
 * afterwards: the same guarded step at both ends of the one window a spawn opens.
 *
 * @param home the state home
 * @param turnRecords the review port
 * @returns the archive's name, `undefined` when there was nothing to move, or the refusal
 */
export async function archiveSupersededVerdict({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: ReviewStores;
}): Promise<Result<string | undefined, TurnRecordError>> {
  const ingested = await ingestWaitingVerdict({ askIdentity, home, turnRecords });
  if (ingested.isErr()) {
    return err(ingested.error);
  }
  const state = await readReviewRecordState({ askIdentity, home, turnRecords });
  const outgoing = state.kind === "present" ? state.record : undefined;
  return archiveVerdictFile({
    askIdentity,
    home,
    reviewer: outgoing === undefined ? "unknown-reviewer" : outgoing.reviewer.sessionId,
    spawnedAt: outgoing === undefined ? "unknown-time" : outgoing.spawnedAt,
    turnRecords,
  });
}

/**
 * Persist the packet and the record for one review, archiving any verdict the previous round left behind. The
 * archive FIRST, then the packet (stored, and materialised into the drop where the reviewer reads it), then the
 * record: a record naming a packet that does not exist yet is the boot-versus-delivery race `dispatch.ts` closes, and a
 * record readable while the old verdict still stands is the poll-kills-its-own-reviewer defect in this module's header.
 *
 * @param packet the packet text the reviewer reads
 * @param record the review record, whose `packetPath`/`verdictPath` name the drop
 * @param home the resolved state home
 * @param turnRecords the review port
 * @returns where a superseded verdict was archived to, `undefined` when the round left none, or the refusal
 */
export async function writeReview({
  packet,
  record,
  home,
  turnRecords,
}: {
  packet: string;
  record: ReviewRecord;
  home: string;
  turnRecords: ReviewStores;
}): Promise<Result<string | undefined, TurnRecordError>> {
  const archived = await archiveSupersededVerdict({ askIdentity: record, home, turnRecords });
  if (archived.isErr()) {
    return err(archived.error);
  }
  const stored = await storeReview({ home, packet, record, turnRecords });
  return stored.map(() => archived.value);
}

/**
 * Persist the packet and the record for one review WITHOUT archiving — the store half of {@link writeReview}, for
 * `turn review`'s open, which archives before it spawns and stores once the reviewer holds its pickup: an archive
 * after the spawn would read the still-standing OUTGOING record and could file the new reviewer's own fast verdict
 * under the outgoing reviewer's name. The packet is stored, then materialised into the drop, then the record.
 *
 * @param packet the packet text the reviewer reads
 * @param record the review record, whose `packetPath`/`verdictPath` name the drop
 * @param home the resolved state home
 * @param turnRecords the review port
 * @returns nothing, or the refusal
 */
async function storeReview({
  packet,
  record,
  home,
  turnRecords,
}: {
  packet: string;
  record: ReviewRecord;
  home: string;
  turnRecords: ReviewStores;
}): Promise<Result<void, TurnRecordError>> {
  const stored = await turnRecords.reviews.writePacket({ home, identity: record, markdown: packet });
  if (stored.isErr()) {
    return err(stored.error);
  }
  const placed = materialiseInDrop({ home, identity: record, name: PACKET_FILE, text: packet });
  if (placed.isErr()) {
    return err(placed.error);
  }
  return turnRecords.reviews.writeRecord({ home, record });
}

/**
 * Stamp a review record as released, so nothing later tries to close the workspace again — one compare-and-set from
 * the revision just read. A record that has gone missing is not recreated.
 *
 * @param atIso when the release happened
 * @param home the resolved state home
 * @param record the review whose reviewer was just released
 * @param turnRecords the review port
 * @returns nothing, or the refusal (a conflict when the record moved since it was read)
 */
export async function markReviewerReleased({
  atIso,
  home,
  record,
  turnRecords,
}: {
  atIso: string;
  home: string;
  record: ReviewRecord;
  turnRecords: ReviewStores;
}): Promise<Result<void, TurnRecordError>> {
  const stored = await turnRecords.reviews.readRecord({ home, identity: record });
  if (stored.isErr() || stored.value === undefined) {
    return stored.map(() => undefined);
  }
  return turnRecords.reviews.replaceRecord({
    expectedRevision: stored.value.revision,
    home,
    record: { ...record, releasedAt: atIso },
  });
}

/**
 * One ask's review record as it reads, with ABSENT kept apart from UNREADABLE. A record that is there but will not
 * decode — or a store that cannot be reached — may still name a live reviewer, so reading it as "no review" would
 * open a second one beside it. `path` is the record's store locator.
 */
export type ReviewRecordState =
  | { readonly kind: "absent"; readonly path: string }
  | { readonly kind: "unreadable"; readonly path: string; readonly reason: string }
  | { readonly kind: "present"; readonly path: string; readonly record: ReviewRecord };

/**
 * Read one ask's review record back, classified.
 *
 * @param askIdentity the exact ask
 * @param home the resolved state home
 * @param turnRecords the review port
 * @returns the record's state, naming the store locator it was read from
 */
export async function readReviewRecordState({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: ReviewStores;
}): Promise<ReviewRecordState> {
  const path = `store:slack-review-records/${askKeyOf({ identity: askIdentity })}`;
  const read = await turnRecords.reviews.readRecord({ home, identity: askIdentity });
  if (read.isErr()) {
    return { kind: "unreadable", path, reason: read.error.message };
  }
  return read.value === undefined ? { kind: "absent", path } : { kind: "present", path, record: read.value.document };
}

/**
 * Read one ask's review record back, validated. Absent, or a record that will not decode, is `undefined` — no record
 * is the ordinary state for an ask nobody asked to review — but a store that cannot be reached refuses. A caller that
 * would ACT on "no review" reads {@link readReviewRecordState}.
 *
 * @param askIdentity the exact ask
 * @param home the resolved state home
 * @param turnRecords the review port
 * @returns the record, `undefined`, or the outage
 */
export async function readReviewRecord({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: ReviewStores;
}): Promise<Result<ReviewRecord | undefined, TurnRecordError>> {
  const read = await turnRecords.reviews.readRecord({ home, identity: askIdentity });
  if (read.isOk()) {
    return ok(read.value?.document);
  }
  return read.error.code === "TURN_RECORD_INVALID" ? ok(undefined) : err(read.error);
}

/**
 * Read a review's current verdict, classified for `reviewPollTruth`: ingest a waiting drop first, then judge the stored
 * row. No row is `absent`; a drop or store that cannot be read is `invalid` with its reason, because reading it as
 * absent would leave the poll calling a reviewer `working` forever; bytes that do not parse are `invalid` with the
 * parser's reasons; a verdict written by a PREVIOUS round's reviewer is `superseded`, never `present`.
 *
 * @param record the review whose verdict to read, and whose `reviewerSession` says whose verdict counts
 * @param home the resolved state home
 * @param turnRecords the review port
 * @returns how the verdict read
 */
export async function readVerdictFile({
  record,
  home,
  turnRecords,
}: {
  record: ReviewRecord;
  home: string;
  turnRecords: ReviewStores;
}): Promise<VerdictFileRead> {
  const ingested = await ingestWaitingVerdict({ askIdentity: record, home, turnRecords });
  if (ingested.isErr()) {
    return { kind: "invalid", reason: `--verdict ${record.verdictPath}: ${ingested.error.message}` };
  }
  const askKey = askKeyOf({ identity: record });
  const stored = await turnRecords.reviews.readVerdict({ askKey, fileName: CURRENT_VERDICT_FILE, home });
  if (stored.isErr()) {
    return { kind: "invalid", reason: `--verdict ${record.verdictPath}: ${stored.error.message}` };
  }
  if (stored.value === undefined) {
    return { kind: "absent" };
  }
  const verdict = parseReviewVerdictText({ path: record.verdictPath, text: stored.value.document });
  if (verdict.isErr()) {
    return { kind: "invalid", reason: verdict.error.join("; ") };
  }
  return verdictSpeaksForReviewer({ reviewerSession: record.reviewerSession, verdict: verdict.value })
    ? { kind: "present", verdict: verdict.value }
    : { kind: "superseded", verdict: verdict.value, wroteIt: verdict.value.reviewerSession };
}

/**
 * Snapshot the answer a round is about to review, so a later round can compare against it. Idempotent: the same
 * answer rewrites the same row with the same document.
 *
 * @param answer the parsed answer being reviewed
 * @param digest the digest the round's verdict will bind to
 * @param home the resolved state home
 * @param askIdentity the ask being reviewed
 * @param turnRecords the review port
 * @returns nothing, or the refusal
 */
export async function writeReviewedAnswer({
  answer,
  digest,
  home,
  askIdentity,
  turnRecords,
}: {
  answer: unknown;
  digest: string;
  home: string;
  askIdentity: AskIdentity;
  turnRecords: ReviewStores;
}): Promise<Result<void, TurnRecordError>> {
  return turnRecords.reviews.writeReviewedAnswer({
    askKey: askKeyOf({ identity: askIdentity }),
    fileName: reviewedAnswerFileName({ digest }),
    home,
    snapshot: answer,
  });
}

/**
 * Which paths of the answer moved since the round whose settlement is being carried. `undefined` — "cannot tell",
 * which the packet renders differently from "nothing moved" — whenever the previous round bound no digest, or its
 * answer cannot be read back: each fails closed to a full re-verification rather than to an empty change list.
 *
 * @param answer the answer this round will review
 * @param askIdentity the ask being reviewed
 * @param home the resolved state home
 * @param inherited what this round inherits, carrying the digest the previous verdict was bound to
 * @param turnRecords the review port
 * @returns the change list, or `undefined` when there is nothing sound to compare against
 */
export async function previousAnswerChanges({
  answer,
  askIdentity,
  home,
  inherited,
  turnRecords,
}: {
  answer: unknown;
  askIdentity: AskIdentity;
  home: string;
  inherited: { readonly settledDigest: string | undefined };
  turnRecords: ReviewStores;
}): Promise<readonly AnswerChange[] | undefined> {
  if (inherited.settledDigest === undefined) {
    return undefined;
  }
  const before = await turnRecords.reviews.readReviewedAnswer({
    askKey: askKeyOf({ identity: askIdentity }),
    fileName: reviewedAnswerFileName({ digest: inherited.settledDigest }),
    home,
  });
  if (before.isErr() || before.value === undefined || unparseableImportReason({ value: before.value }) !== undefined) {
    return undefined;
  }
  return structuralChanges({ after: answer, before: before.value });
}
