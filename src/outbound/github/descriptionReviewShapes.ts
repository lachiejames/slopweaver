/**
 * The record shapes `./descriptionReviewStore.ts` accepts back off disk — pure. A preparation and a receipt are each
 * read under every schema this domain wrote. Thread history is required at the schema that carries it and refused at
 * an earlier one; an earlier receipt's stray reviewed delta is never read, so it is neither required nor refused.
 */
import { isRecord } from "#lib/parsers.js";

import type { SupervisorSession } from "../../supervisor/session.js";
import { changeDigestOf, isTreeDeltaEntry } from "./descriptionChangeDigest.js";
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

/**
 * Whether a parsed value is a preparation this domain wrote: schema 4 now, schema 3 before the packet carried thread
 * history, or schema 2 before the layout moved.
 *
 * @returns true for a schema-4, schema-3 or schema-2 preparation record
 */
export function isPreparation(value: unknown): value is StoredDescriptionReviewPreparation {
  return (
    isRecord(value) &&
    (value["schemaVersion"] === 4 || value["schemaVersion"] === 3 || value["schemaVersion"] === 2) &&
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
  if (record["schemaVersion"] !== 4) {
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
 * Whether a parsed value is a receipt shape this domain writes or wrote: schema 4 now, carrying the tree delta its
 * reviewer read; schema 3 before that, naming the threads its reviewer was told are history but not the delta; or
 * schema 2 from before that, whose reviewer saw every comment as live. A receipt from before comments were bound
 * (schema 1) is not: it never certified the comments, so it is skipped when listed and refused when read.
 *
 * @returns true for a schema-4, schema-3 or schema-2 receipt
 */
export function isDescriptionReviewReceipt(value: unknown): value is DescriptionReviewReceipt {
  return (
    isRecord(value) &&
    (value["schemaVersion"] === 4 || value["schemaVersion"] === 3 || value["schemaVersion"] === 2) &&
    historyFieldFits({ carriedFrom: 3, record: value }) &&
    deltaFieldFits({ record: value }) &&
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
