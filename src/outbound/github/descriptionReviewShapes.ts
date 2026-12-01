/**
 * The record shapes `./descriptionReviewStore.ts` accepts back off disk — pure. A preparation and a receipt are each
 * read under every schema this domain wrote. Thread history is required at the schema that carries it and refused at
 * an earlier one; an earlier receipt's stray reviewed delta is never read, so it is neither required nor refused.
 */
import { isRecord } from "#lib/parsers.js";

import type { SupervisorSession } from "../../supervisor/session.js";
import { changeDigestOf, isTreeDeltaEntry } from "./descriptionChangeDigest.js";
import { existingCommentsMatching } from "./descriptionReviewCommentShapes.js";
import type {
  DescriptionReviewManifest,
  DescriptionReviewReceipt,
  StoredDescriptionReviewPreparation,
} from "./descriptionReviewTypes.js";

/** Whether a value is a recorded session or the explicit null this domain writes for none. */
function isSessionOrNull(value: unknown): value is SupervisorSession | null {
  if (value === null) {
    return true;
  }
  return (
    isRecord(value) &&
    (value["host"] === "claude-code" || value["host"] === "codex" || value["host"] === "explicit") &&
    typeof value["id"] === "string"
  );
}

/** Whether a parsed value is the manifest shape this domain writes. */
function isManifest(value: unknown): value is DescriptionReviewManifest {
  return (
    isRecord(value) &&
    value["schemaVersion"] === 2 &&
    [
      "repository",
      "baseBranch",
      "titleSha256",
      "bodySha256",
      "commentsSha256",
      "existingCommentsSha256",
      "changeDigest",
      "rulesSha256",
    ].every((key) => typeof value[key] === "string") &&
    Array.isArray(value["images"]) &&
    value["images"].every(
      (image: unknown) =>
        isRecord(image) && ["url", "sha256", "proves", "receiptId"].every((key) => typeof image[key] === "string"),
    )
  );
}

/** Whether a value is a list of distinct, non-empty strings: the thread ids a packet showed as history. */
function isDistinctIdList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.every((item: unknown) => typeof item === "string" && item.length > 0) &&
    new Set(value).size === value.length
  );
}

/**
 * Whether a record's history field matches its schema: a list of distinct ids at the schema that carries it, and
 * absent at an earlier one, which never showed history.
 */
function historyFieldFits({ record, carriedFrom }: { record: Record<string, unknown>; carriedFrom: number }): boolean {
  const version = record["schemaVersion"];
  if (typeof version === "number" && version >= carriedFrom) {
    return isDistinctIdList(record["historicalReviewThreadIds"]);
  }
  return !("historicalReviewThreadIds" in record);
}

/** Whether a record's schema is one this domain wrote, from schema 2 to {@link newest}. */
function knownSchema({ record, newest }: { record: Record<string, unknown>; newest: number }): boolean {
  const version = record["schemaVersion"];
  return typeof version === "number" && Number.isInteger(version) && version >= 2 && version <= newest;
}

/**
 * Whether a parsed value is a preparation this domain wrote: schema 7 now, schema 6 before its check 3 expected the
 * pull request's own repository, schema 5 before its ledger answered each check, schema 4 before the packet carried a
 * units file, schema 3 before it carried thread history, or schema 2 before the layout moved.
 *
 * @returns true for a preparation record of schema 2 to 7
 */
export function isPreparation(value: unknown): value is StoredDescriptionReviewPreparation {
  return (
    isRecord(value) &&
    knownSchema({ newest: 7, record: value }) &&
    historyFieldFits({ carriedFrom: 4, record: value }) &&
    ["preparationId", "createdAtIso", "manifestSha256", "baseSha", "headSha"].every(
      (key) => typeof value[key] === "string",
    ) &&
    isManifest(value["manifest"]) &&
    isSessionOrNull(value["preparedBy"])
  );
}

/**
 * Whether a record's reviewed delta matches its schema: at schema 4, a list of entries that hashes to the manifest's
 * own change digest. An earlier receipt is read exactly as before schema 4 existed, which never looked at the field:
 * its carry reads the packet repository's delta whatever the record holds.
 */
function deltaFieldFits({ record }: { record: Record<string, unknown> }): boolean {
  const version = record["schemaVersion"];
  if (typeof version !== "number" || version < 4) {
    return true;
  }
  const delta = record["reviewedTreeDelta"];
  const manifest = record["manifest"];
  return (
    Array.isArray(delta) &&
    delta.every((entry: unknown) => isTreeDeltaEntry(entry)) &&
    isRecord(manifest) &&
    changeDigestOf({ entries: delta }) === manifest["changeDigest"]
  );
}

/**
 * Whether a record's reviewed existing comments match its schema: at schema 5, the comments shape hashing to the
 * manifest's own `existingCommentsSha256`, and absent before it.
 */
function commentsFieldFits({ record }: { record: Record<string, unknown> }): boolean {
  if (record["schemaVersion"] !== 5) {
    return !("reviewedExistingComments" in record);
  }
  const manifest = record["manifest"];
  return (
    isRecord(manifest) &&
    typeof manifest["existingCommentsSha256"] === "string" &&
    existingCommentsMatching({
      existingCommentsSha256: manifest["existingCommentsSha256"],
      source: "the receipt's reviewedExistingComments",
      value: record["reviewedExistingComments"],
    }).isOk()
  );
}

/**
 * Whether a parsed value is a receipt shape this domain writes or wrote: schema 5 now, carrying the existing comments
 * its reviewer read; schema 4 before that, carrying the tree delta; schema 3, naming the threads its reviewer was told
 * are history but not the delta; or schema 2, whose reviewer saw every comment as live. A receipt from before
 * comments were bound (schema 1) is not: it never certified the comments, so it is skipped when listed and refused
 * when read.
 *
 * @returns true for a receipt of schema 2 to 5
 */
export function isDescriptionReviewReceipt(value: unknown): value is DescriptionReviewReceipt {
  return (
    isRecord(value) &&
    knownSchema({ newest: 5, record: value }) &&
    historyFieldFits({ carriedFrom: 3, record: value }) &&
    deltaFieldFits({ record: value }) &&
    commentsFieldFits({ record: value }) &&
    ["receiptId", "preparationId", "manifestSha256", "reviewId", "summary", "recordedAtIso"].every(
      (key) => typeof value[key] === "string",
    ) &&
    (value["reviewer"] === "codex" || value["reviewer"] === "claude-fallback") &&
    (value["verdict"] === "CLEAN" || value["verdict"] === "BROKEN") &&
    isManifest(value["manifest"]) &&
    isSessionOrNull(value["preparedBy"]) &&
    isSessionOrNull(value["recordedBy"])
  );
}
