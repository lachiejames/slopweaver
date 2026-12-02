/**
 * Where description reviews live — the effectful edge of `./descriptionReview.ts`.
 *
 * Under `$SLOPWEAVER_HOME/pr-description-reviews/`:
 *
 * - `preparations/<id>/` — one immutable directory per `github pr review-prepare`: `preparation.json` and
 *   `repo/`, the packet repository a fresh reviewer is pointed at (`./descriptionReviewPacket.ts` builds it),
 *   removed once nothing can read it again (`./descriptionReviewReapStore.ts`);
 * - `receipts/<manifest sha256>.json` — one receipt per distinct packet, created exclusively, so a second pass on
 *   unchanged bytes loses the create and is refused by name rather than overwriting the first verdict.
 *
 * Nothing here is committed to the pull request's branch: a receipt file on the branch would change the very
 * change set its digest binds. The check lives in the write verb, which reads this store.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isRecord } from "#lib/parsers.js";
import { isNotFoundError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse, safeJsonStringify } from "#lib/safeJson.js";
import { createFileExclusive, ensureDirectory } from "#lib/writeAtomic.js";

import { diffSha256, gitCommitDiffCommand } from "../../codex/diff.js";
import { runGitChecked } from "../../codex/gitRun.js";
import { stateHomePaths } from "../../stateHome.js";
import { manifestSha256Of, type PacketCommitFacts, textSha256 } from "./descriptionReview.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";
import { isDescriptionReviewReceipt, isPreparation } from "./descriptionReviewShapes.js";
import {
  type DescriptionReviewPreparation,
  type DescriptionReviewReceipt,
  type StoredDescriptionReviewPreparation,
} from "./descriptionReviewTypes.js";

/** The file inside a preparation directory recording what was committed. */
const PREPARATION_FILENAME = "preparation.json";

/** The packet repository inside a preparation directory — the root a review's record names. */
export const PACKET_REPO_DIRNAME = "repo";

/** The title and body inside the packet repository, at its head commit. */
export const PACKET_TITLE_PATH = "description/title.txt";
export const PACKET_BODY_PATH = "description/body.md";

/** The comments the write posts, inside the packet repository at its head commit. */
export const PACKET_COMMENTS_PATH = "description/comments.json";

/** The units a reviewer's evidence ledger names one by one, at the packet's head commit from schema 5. */
export const PACKET_UNITS_PATH = "description/units.txt";

/** The packet's orientation file, at its head commit from schema 3; a unit carry binds its digest. */
export const PACKET_README_PATH = "README.md";

/**
 * The comments already on the pull request, inside the packet repository: at its head commit under schema 3, at its
 * base under schema 2.
 */
export const PACKET_EXISTING_COMMENTS_PATH = "evidence/pull-request-comments.json";

/**
 * The reviewed tree delta, inside the packet repository: at its head commit under schema 3, at its base under schema
 * 2 (`./descriptionReviewCarry.ts` reads it from the commit the schema names).
 */
export const PACKET_DELTA_PATH = "change/delta.txt";

/**
 * The directory every packet repository is prepared under.
 *
 * @returns `$home/pr-description-reviews/preparations`
 */
export function preparationsDirectory({ home }: { home: string }): string {
  return join(stateHomePaths({ home }).prDescriptionReviews, "preparations");
}

/**
 * The directory receipts are stored in, one file per manifest digest.
 *
 * @returns `$home/pr-description-reviews/receipts`
 */
export function receiptsDirectory({ home }: { home: string }): string {
  return join(stateHomePaths({ home }).prDescriptionReviews, "receipts");
}

/**
 * The one file a packet's receipt is stored in.
 *
 * @returns `$home/pr-description-reviews/receipts/<manifestSha256>.json`
 */
function receiptPath({ home, manifestSha256 }: { home: string; manifestSha256: string }): string {
  return join(receiptsDirectory({ home }), `${manifestSha256}.json`);
}

/**
 * Write a preparation record into its directory.
 *
 * @param directory the preparation's own directory
 * @param preparation the record
 */
export function writePreparationRecord({
  directory,
  preparation,
}: {
  directory: string;
  preparation: DescriptionReviewPreparation;
}): void {
  createFileExclusive({
    contents: `${safeJsonStringify({ label: "description review preparation", space: 2, value: preparation })}\n`,
    path: join(directory, PREPARATION_FILENAME),
  });
}

/**
 * Resolve the preparation a review's recorded repository root names, when it is a description-review packet.
 *
 * @param home the state home
 * @param repoRoot the repository root the review's record names
 * @returns the preparation; `undefined` when the root is not a packet repository under this home; an error when it
 *   is one whose record cannot be read, is not the shape this domain wrote, or whose manifest digest does not match
 */
export function readPreparationAtRoot({
  home,
  repoRoot,
}: {
  home: string;
  repoRoot: string;
}): Result<StoredDescriptionReviewPreparation | undefined, DescriptionReviewError> {
  const preparations = preparationsDirectory({ home });
  if (!existsSync(preparations) || !existsSync(repoRoot) || basename(repoRoot) !== PACKET_REPO_DIRNAME) {
    return ok(undefined);
  }
  const directory = dirname(realpathSync(repoRoot));
  if (dirname(directory) !== realpathSync(preparations)) {
    return ok(undefined);
  }
  const path = join(directory, PREPARATION_FILENAME);
  let parsed: unknown;
  try {
    parsed = safeJsonParse({ label: "description review preparation", text: readFileSync(path, "utf8") });
  } catch (error: unknown) {
    return err(
      DescriptionReviewErrors.preparationFailed({ detail: `${path} cannot be read: ${errorMessage({ error })}` }),
    );
  }
  if (
    !isPreparation(parsed) ||
    parsed.preparationId !== basename(directory) ||
    parsed.manifestSha256 !== manifestSha256Of({ manifest: parsed.manifest })
  ) {
    return err(DescriptionReviewErrors.preparationFailed({ detail: `${path} is not the record this verb writes` }));
  }
  return ok(parsed);
}

/**
 * Read one preparation directory's record by its id, following no link: the reap's read, which needs the record
 * whether or not the packet repository beside it is still there.
 *
 * @param home the state home
 * @param preparationId the directory's name under the preparations directory
 * @returns the record; `undefined` when the directory holds none yet (a prepare still writing it); an error when the
 *   directory is a link or not a directory, or its record is a link, unreadable, or not the record this verb writes
 */
export function readPreparationRecord({
  home,
  preparationId,
}: {
  home: string;
  preparationId: string;
}): Result<StoredDescriptionReviewPreparation | undefined, DescriptionReviewError> {
  const directory = join(preparationsDirectory({ home }), preparationId);
  const path = join(directory, PREPARATION_FILENAME);
  try {
    if (!lstatSync(directory).isDirectory()) {
      return err(DescriptionReviewErrors.preparationFailed({ detail: `${directory} is not a directory` }));
    }
    const record = lstatIfThere({ path });
    if (record === undefined) {
      return ok(undefined);
    }
    if (!record.isFile()) {
      return err(DescriptionReviewErrors.preparationFailed({ detail: `${path} is not a regular file` }));
    }
    const parsed = safeJsonParse({ label: "description review preparation", text: readFileSync(path, "utf8") });
    if (
      !isPreparation(parsed) ||
      parsed.preparationId !== preparationId ||
      parsed.manifestSha256 !== manifestSha256Of({ manifest: parsed.manifest })
    ) {
      return err(DescriptionReviewErrors.preparationFailed({ detail: `${path} is not the record this verb writes` }));
    }
    return ok(parsed);
  } catch (error: unknown) {
    return err(
      DescriptionReviewErrors.preparationFailed({ detail: `${path} cannot be read: ${errorMessage({ error })}` }),
    );
  }
}

/** A path's own entry, a link not followed; `undefined` only when nothing is there. */
function lstatIfThere({ path }: { path: string }): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error: unknown) {
    if (isNotFoundError({ error })) {
      return undefined;
    }
    throw error;
  }
}

/**
 * Read back, from a packet repository, the facts a cited review's commits must reproduce.
 *
 * @param repoRoot the packet repository
 * @param baseSha the review's recorded base commit
 * @param headSha the review's recorded head commit
 * @returns the diff digest and the title, body and comment digests at the head, or why they could not be read
 */
export function packetCommitFacts({
  repoRoot,
  baseSha,
  headSha,
}: {
  repoRoot: string;
  baseSha: string;
  headSha: string;
}): Result<PacketCommitFacts, DescriptionReviewError> {
  const git = ({ args }: { args: readonly string[] }): string =>
    runGitChecked({ args, cwd: repoRoot, label: `git ${args[0]!}` });
  try {
    const diff = git({ args: gitCommitDiffCommand({ commit: headSha, mergeBase: baseSha }).args });
    const title = git({ args: ["cat-file", "blob", `${headSha}:${PACKET_TITLE_PATH}`] });
    const body = git({ args: ["cat-file", "blob", `${headSha}:${PACKET_BODY_PATH}`] });
    const comments = git({ args: ["cat-file", "blob", `${headSha}:${PACKET_COMMENTS_PATH}`] });
    return ok({
      bodySha256: textSha256({ text: body }),
      commentsSha256: textSha256({ text: comments }),
      diffSha256: diffSha256({ diff }),
      titleSha256: textSha256({ text: title }),
    });
  } catch (error: unknown) {
    return err(
      DescriptionReviewErrors.preparationFailed({ detail: `reading ${repoRoot}: ${errorMessage({ error })}` }),
    );
  }
}

/**
 * Read the receipt stored under one manifest digest.
 *
 * @param home the state home
 * @param manifestSha256 the digest of the manifest a write would send
 * @returns the receipt; `undefined` when none is stored; an error when the file is there but is not a receipt
 *   for that digest, so a corrupt receipt is never mistaken for an absent one
 */
export function readReceipt({
  home,
  manifestSha256,
}: {
  home: string;
  manifestSha256: string;
}): Result<DescriptionReviewReceipt | undefined, DescriptionReviewError> {
  const path = receiptPath({ home, manifestSha256 });
  if (!existsSync(path)) {
    return ok(undefined);
  }
  let parsed: unknown;
  try {
    parsed = safeJsonParse({ label: "description review receipt", text: readFileSync(path, "utf8") });
  } catch (error: unknown) {
    return err(DescriptionReviewErrors.receiptUnreadable({ detail: errorMessage({ error }), path }));
  }
  if (!isDescriptionReviewReceipt(parsed)) {
    return err(DescriptionReviewErrors.receiptUnreadable({ detail: "not the receipt shape this verb writes", path }));
  }
  if (parsed.manifestSha256 !== manifestSha256 || manifestSha256Of({ manifest: parsed.manifest }) !== manifestSha256) {
    return err(
      DescriptionReviewErrors.receiptUnreadable({ detail: "its manifest does not hash to its file name", path }),
    );
  }
  return ok(parsed);
}

/**
 * Every receipt that reads, for explaining a refusal. Advisory by design: a file that does not read is skipped
 * here, because the receipt a write actually depends on is read strictly by {@link readReceipt}.
 *
 * @returns the readable receipts, in no particular order
 */
export function listReadableReceipts({ home }: { home: string }): readonly DescriptionReviewReceipt[] {
  const directory = receiptsDirectory({ home });
  if (!existsSync(directory)) {
    return [];
  }
  const receipts: DescriptionReviewReceipt[] = [];
  for (const name of readdirSync(directory)) {
    if (!name.endsWith(".json")) {
      continue;
    }
    const read = readReceipt({ home, manifestSha256: name.slice(0, -".json".length) });
    if (read.isOk() && read.value !== undefined) {
      receipts.push(read.value);
    }
  }
  return receipts;
}

/**
 * Every receipt in the store, read strictly. Unlike {@link listReadableReceipts}, one file that does not read refuses
 * the whole listing, so a corrupt newer review is never skipped in favour of an older one.
 *
 * @returns every stored receipt, or the first file that does not read
 */
export function readEveryReceipt({
  home,
}: {
  home: string;
}): Result<readonly DescriptionReviewReceipt[], DescriptionReviewError> {
  const directory = receiptsDirectory({ home });
  if (!existsSync(directory)) {
    return ok([]);
  }
  const receipts: DescriptionReviewReceipt[] = [];
  for (const name of readdirSync(directory).filter((one) => one.endsWith(".json"))) {
    const read = readReceipt({ home, manifestSha256: name.slice(0, -".json".length) });
    if (read.isErr()) {
      return err(read.error);
    }
    if (read.value !== undefined) {
      receipts.push(read.value);
    }
  }
  return ok(receipts);
}

/** The receipt schema that stores a unit ledger; no earlier one can be a unit carry's source or a later failure. */
const UNIT_LEDGER_RECEIPT_SCHEMA = 6;

/**
 * Whether one stored file provably predates the unit ledger: it parses as a JSON object whose top-level
 * `schemaVersion` is an integer below {@link UNIT_LEDGER_RECEIPT_SCHEMA}. Anything else answers false, so the strict
 * read decides it.
 *
 * @param path the stored receipt file
 * @returns true only for a file the unit carry can skip
 */
function predatesUnitLedger({ path }: { path: string }): boolean {
  let parsed: unknown;
  try {
    parsed = safeJsonParse({ label: "description review receipt", text: readFileSync(path, "utf8") });
  } catch {
    return false;
  }
  if (!isRecord(parsed)) {
    return false;
  }
  const version = parsed["schemaVersion"];
  return typeof version === "number" && Number.isInteger(version) && version < UNIT_LEDGER_RECEIPT_SCHEMA;
}

/**
 * Every receipt a unit carry could read, strictly. A file whose top-level `schemaVersion` is an integer below 6 is
 * skipped, because a source and a later failure both need the unit ledger only schema 6 stores. Every other file that
 * does not read refuses the whole listing, exactly as {@link readEveryReceipt} does: one that does not parse, is not
 * an object, carries no integer `schemaVersion`, claims a schema above 6, or claims 6 and fails its shape or hash.
 *
 * @returns every stored schema-6 receipt, or the first file that does not read
 */
export function readUnitLedgerReceipts({
  home,
}: {
  home: string;
}): Result<readonly DescriptionReviewReceipt[], DescriptionReviewError> {
  const directory = receiptsDirectory({ home });
  if (!existsSync(directory)) {
    return ok([]);
  }
  const receipts: DescriptionReviewReceipt[] = [];
  for (const name of readdirSync(directory).filter((one) => one.endsWith(".json"))) {
    if (predatesUnitLedger({ path: join(directory, name) })) {
      continue;
    }
    const read = readReceipt({ home, manifestSha256: name.slice(0, -".json".length) });
    if (read.isErr()) {
      return err(read.error);
    }
    if (read.value !== undefined) {
      receipts.push(read.value);
    }
  }
  return ok(receipts);
}

/**
 * Store a receipt under its manifest digest, exactly once.
 *
 * @param home the state home
 * @param receipt the receipt to store
 * @returns the path written; ALREADY_REVIEWED naming the stored receipt when this packet already has one
 */
export function writeReceiptOnce({
  home,
  receipt,
}: {
  home: string;
  receipt: DescriptionReviewReceipt;
}): Result<string, DescriptionReviewError> {
  const path = receiptPath({ home, manifestSha256: receipt.manifestSha256 });
  try {
    ensureDirectory({ directory: receiptsDirectory({ home }) });
    createFileExclusive({
      contents: `${safeJsonStringify({ label: "description review receipt", space: 2, value: receipt })}\n`,
      path,
    });
    return ok(path);
  } catch (error: unknown) {
    if (isRecord(error) && error["code"] === "EEXIST") {
      return readReceipt({ home, manifestSha256: receipt.manifestSha256 }).andThen((stored) =>
        err(
          stored === undefined
            ? DescriptionReviewErrors.receiptWriteFailed({ detail: "it appeared and vanished during the write", path })
            : DescriptionReviewErrors.alreadyReviewed({
                manifestSha256: receipt.manifestSha256,
                receiptId: stored.receiptId,
                verdict: stored.verdict,
              }),
        ),
      );
    }
    return err(DescriptionReviewErrors.receiptWriteFailed({ detail: errorMessage({ error }), path }));
  }
}
