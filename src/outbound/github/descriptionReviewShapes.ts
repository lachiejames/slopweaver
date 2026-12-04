/**
 * The record shapes `./descriptionReviewStore.ts` accepts back off disk — pure. A preparation and a receipt are each
 * read under every schema this domain wrote. Thread history is required at the schema that carries it and refused at
 * an earlier one; an earlier receipt's stray reviewed delta is never read, so it is neither required nor refused.
 */
import { isRecord } from "#lib/parsers.js";

import { isPatchIdentitySha256 } from "../../codex/patchIdentity.js";
import type { SupervisorSession } from "../../supervisor/session.js";
import { changeDigestOf, isTreeDeltaEntry } from "./descriptionChangeDigest.js";
import { existingCommentsMatching } from "./descriptionReviewCommentShapes.js";
import { isSentenceUnitId } from "./descriptionReviewSentences.js";
import type {
  CarriedDescriptionUnit,
  DescriptionReviewManifest,
  DescriptionReviewReceipt,
  ReviewedDescriptionUnit,
  StoredDescriptionReviewPreparation,
  UnitCheckStatus,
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

/**
 * Whether a manifest's evidence field matches its schema: a sha256 at schema 3, which binds the cited evidence, and
 * absent at schema 2, which never did.
 */
function evidenceFieldFits({ record }: { record: Record<string, unknown> }): boolean {
  if (record["schemaVersion"] === 2) {
    return !("evidenceSha256" in record);
  }
  const evidence = record["evidenceSha256"];
  return record["schemaVersion"] === 3 && typeof evidence === "string" && /^[0-9a-f]{64}$/u.test(evidence);
}

/** Whether a parsed value is a manifest shape this domain writes or wrote: schema 3, or schema 2 before evidence. */
function isManifest(value: unknown): value is DescriptionReviewManifest {
  return (
    isRecord(value) &&
    evidenceFieldFits({ record: value }) &&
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

/**
 * Whether a record's manifest schema is one its own schema could carry: an evidence-bound manifest only from
 * `boundFrom`, the first record schema written after evidence was bound, so an older record claiming one fails
 * closed rather than reading as a review over evidence it never committed.
 */
function manifestSchemaFits({ record, boundFrom }: { record: Record<string, unknown>; boundFrom: number }): boolean {
  const manifest = record["manifest"];
  const version = record["schemaVersion"];
  if (!isRecord(manifest) || manifest["schemaVersion"] !== 3) {
    return true;
  }
  return typeof version === "number" && version >= boundFrom;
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
 * The newest preparation schema this checkout writes and reads. A receipt answering a newer packet was written by a
 * newer checkout, so a store read passes over it by name (`./descriptionReviewReceiptListing.ts`).
 */
export const NEWEST_PREPARATION_SCHEMA = 11;

/** The receipt schema that records its packet's head branch, written over a schema-11 packet and nothing else. */
const BRANCH_BOUND_RECEIPT_SCHEMA = 8;

/**
 * Whether a record's head branch matches its schema: a non-empty string exactly at the schema that records one, and
 * absent at every other, so an older record never gains a branch it was not prepared with.
 */
function headBranchFieldFits({ record, recordedAt }: { record: Record<string, unknown>; recordedAt: number }): boolean {
  if (record["schemaVersion"] !== recordedAt) {
    return !("headBranch" in record);
  }
  const branch = record["headBranch"];
  return typeof branch === "string" && branch.length > 0;
}

/**
 * Whether a parsed value is a preparation this domain wrote: schema 11 now, schema 10 before it recorded the pull
 * request's head branch, schema 9 before its ledger answered each
 * sentence's per-sentence rulings, schema 8 before its check 3 narrowed to the repository's exact address, schema 7 before its rules check split in two, schema 6 before its check 3 expected
 * the pull request's own repository, schema 5 before its ledger answered each check, schema 4 before the packet
 * carried a units file, schema 3 before it carried thread history, or schema 2 before the layout moved.
 *
 * @returns true for a preparation record of schema 2 to {@link NEWEST_PREPARATION_SCHEMA}
 */
export function isPreparation(value: unknown): value is StoredDescriptionReviewPreparation {
  return (
    isRecord(value) &&
    knownSchema({ newest: NEWEST_PREPARATION_SCHEMA, record: value }) &&
    historyFieldFits({ carriedFrom: 4, record: value }) &&
    headBranchFieldFits({ record: value, recordedAt: NEWEST_PREPARATION_SCHEMA }) &&
    ["preparationId", "createdAtIso", "manifestSha256", "baseSha", "headSha"].every(
      (key) => typeof value[key] === "string",
    ) &&
    isManifest(value["manifest"]) &&
    manifestSchemaFits({ boundFrom: 8, record: value }) &&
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

/** Whether a record's schema is one that stores a unit ledger: 6, 7 with its patch evidence, or 8 with its branch too. */
function storesUnitLedger({ record }: { record: Record<string, unknown> }): boolean {
  return record["schemaVersion"] === 6 || storesPatch({ record });
}

/** Whether a record's schema is one that stores the patch its reviewer read: 7, or 8 with its head branch. */
function storesPatch({ record }: { record: Record<string, unknown> }): boolean {
  return record["schemaVersion"] === 7 || record["schemaVersion"] === BRANCH_BOUND_RECEIPT_SCHEMA;
}

/**
 * Whether a record's reviewed existing comments match its schema: from schema 5, the comments shape hashing to the
 * manifest's own `existingCommentsSha256`, and absent before it.
 */
function commentsFieldFits({ record }: { record: Record<string, unknown> }): boolean {
  if (record["schemaVersion"] !== 5 && !storesUnitLedger({ record })) {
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

/** How many checks a schema-8 packet's ledger answers per unit. */
const SIX_CHECKS = 6;

/** Whether a value is one check status, as a unit ledger stores it. */
function isCheckStatus(value: unknown): value is UnitCheckStatus {
  return value === "ok" || value === "broken";
}

/**
 * A guard for a list of exactly {@link count} check statuses. A factory, because a type predicate cannot destructure
 * its parameter (TS1230) and a positional count beside it could be transposed.
 */
function checkListGuard({ count }: { count: number }): (value: unknown) => value is readonly UnitCheckStatus[] {
  return (value): value is readonly UnitCheckStatus[] =>
    Array.isArray(value) && value.length === count && value.every((status: unknown) => isCheckStatus(status));
}

/**
 * A guard for one stored unit: an id, its text, and {@link count} checks. A schema-10 sentence id is never a stored
 * unit: its verdict sits in its unit's checks, so a receipt naming one was not written by `review-record`.
 */
function reviewedUnitGuard({ count }: { count: number }): (value: unknown) => value is ReviewedDescriptionUnit {
  const isCheckList = checkListGuard({ count });
  return (value): value is ReviewedDescriptionUnit =>
    isRecord(value) &&
    typeof value["id"] === "string" &&
    value["id"].length > 0 &&
    !isSentenceUnitId({ id: value["id"] }) &&
    typeof value["text"] === "string" &&
    isCheckList(value["checks"]);
}

/**
 * A guard for one stored override against the ledger it sits beside: a unit the ledger names, distinct checks from 1
 * to {@link count}, each broken in the fresh checks and ok in the effective ones, every other check the same in both,
 * and a non-empty reason.
 */
function carriedUnitGuard({
  count,
  ledger,
}: {
  count: number;
  ledger: ReadonlyMap<string, ReviewedDescriptionUnit>;
}): (value: unknown) => value is CarriedDescriptionUnit {
  const isCheckList = checkListGuard({ count });
  return (value): value is CarriedDescriptionUnit => {
    if (!isRecord(value) || typeof value["unitId"] !== "string") {
      return false;
    }
    const unit = ledger.get(value["unitId"]);
    const fresh = value["freshChecks"];
    const carried = value["carriedChecks"];
    if (unit === undefined || !isCheckList(fresh) || !Array.isArray(carried)) {
      return false;
    }
    return carriedChecksFit({ carried, count, fresh, unit, value });
  };
}

/**
 * Whether an override's reason, source and carried checks fit the unit it names: the second half of
 * {@link carriedUnitGuard}, once the unit and both check lists are known to be there.
 */
function carriedChecksFit({
  value,
  unit,
  fresh,
  carried,
  count,
}: {
  value: Record<string, unknown>;
  unit: ReviewedDescriptionUnit;
  fresh: readonly UnitCheckStatus[];
  carried: readonly unknown[];
  count: number;
}): boolean {
  return (
    typeof value["fromReceiptId"] === "string" &&
    value["fromReceiptId"].length > 0 &&
    typeof value["freshReason"] === "string" &&
    value["freshReason"].length > 0 &&
    carried.length > 0 &&
    new Set(carried).size === carried.length &&
    carried.every(
      (check: unknown) => typeof check === "number" && Number.isInteger(check) && check >= 1 && check <= count,
    ) &&
    // Every position is accounted for: a carried check went from broken to ok, and every other check is the fresh
    // status unchanged, so a fresh break no override names can never read ok in the effective ledger.
    fresh.every((status, index) =>
      carried.includes(index + 1) ? status === "broken" && unit.checks[index] === "ok" : unit.checks[index] === status,
    )
  );
}

/**
 * Whether the packet schema a unit-ledger receipt answered is one its own schema was written over: 8 for schema 6,
 * 8 to 10 for schema 7, and 11 alone for schema 8, the only one written since packets recorded their branch.
 */
function answeredPacketFits({ record }: { record: Record<string, unknown> }): boolean {
  const preparationSchema = record["preparationSchemaVersion"];
  switch (record["schemaVersion"]) {
    case 6: {
      return preparationSchema === 8;
    }
    case 7: {
      return preparationSchema === 8 || preparationSchema === 9 || preparationSchema === 10;
    }
    case BRANCH_BOUND_RECEIPT_SCHEMA: {
      return preparationSchema === NEWEST_PREPARATION_SCHEMA;
    }
    default: {
      return false;
    }
  }
}

/**
 * Whether a schema-6, schema-7 or schema-8 receipt's unit ledger fits: the six-check packet it answered
 * ({@link answeredPacketFits}), a README digest, six
 * checks for every distinct unit, overrides that each name a unit and a broken-to-ok check, an effective verdict
 * BROKEN exactly when a stored check is broken, and a fresh verdict BROKEN exactly when that or an override is. An
 * earlier receipt is read exactly as before schema 6 existed, never looking at these fields.
 */
function unitLedgerFieldsFit({ record }: { record: Record<string, unknown> }): boolean {
  if (!storesUnitLedger({ record })) {
    return true;
  }
  const units: unknown = record["reviewedUnitLedger"];
  const carried: unknown = record["carriedUnits"];
  const readme = record["packetReadmeSha256"];
  if (
    !answeredPacketFits({ record }) ||
    typeof readme !== "string" ||
    !/^[0-9a-f]{64}$/u.test(readme) ||
    !Array.isArray(units) ||
    units.length === 0 ||
    !units.every(reviewedUnitGuard({ count: SIX_CHECKS })) ||
    !Array.isArray(carried)
  ) {
    return false;
  }
  const ledger = new Map(units.map((unit): [string, ReviewedDescriptionUnit] => [unit.id, unit]));
  if (ledger.size !== units.length || !carried.every(carriedUnitGuard({ count: SIX_CHECKS, ledger }))) {
    return false;
  }
  const carriedIds = carried.map((one) => one.unitId);
  const anyBroken = units.some((unit) => unit.checks.includes("broken"));
  const freshBroken = anyBroken || carried.length > 0;
  return (
    new Set(carriedIds).size === carriedIds.length &&
    record["verdict"] === (anyBroken ? "BROKEN" : "CLEAN") &&
    record["freshVerdict"] === (freshBroken ? "BROKEN" : "CLEAN")
  );
}

/**
 * Whether a record's reviewed patch matches its schema: at schema 7 or 8, exactly a patch identity digest and the
 * sorted, distinct binary paths, each one the reviewed delta touches; absent before it, which never read the patch.
 */
function patchFieldFits({ record }: { record: Record<string, unknown> }): boolean {
  if (!storesPatch({ record })) {
    return !("reviewedPatch" in record);
  }
  const patch = record["reviewedPatch"];
  const delta = record["reviewedTreeDelta"];
  if (!isRecord(patch) || Object.keys(patch).length !== 2 || !Array.isArray(delta)) {
    return false;
  }
  const binary: unknown = patch["binaryPaths"];
  const deltaPaths = new Set(delta.map((entry: unknown) => (isRecord(entry) ? entry["path"] : undefined)));
  return (
    isPatchIdentitySha256(patch["patchIdentitySha256"]) &&
    Array.isArray(binary) &&
    binary.every(
      (path: unknown, index) =>
        typeof path === "string" && deltaPaths.has(path) && (index === 0 || String(binary[index - 1]) < path),
    )
  );
}

/**
 * Whether a parsed value is a receipt shape this domain writes or wrote: schema 8 over a schema-11 packet, carrying its
 * effective unit ledger, the evidence of the patch its reviewer read and its packet's head branch; schema 7 over a
 * schema-8 to schema-10 packet, the same without the branch; schema 6, the same without the patch
 * evidence; schema 5 over an earlier packet, carrying the existing comments its reviewer read; schema 4
 * before that, carrying the tree delta; schema 3, naming the threads its reviewer was told are history but not the
 * delta; or schema 2, whose reviewer saw every comment as live. A receipt from before comments were bound (schema 1)
 * is not: it never certified the comments, so it is skipped when listed and refused when read.
 *
 * @returns true for a receipt of schema 2 to 8
 */
export function isDescriptionReviewReceipt(value: unknown): value is DescriptionReviewReceipt {
  return (
    isRecord(value) &&
    knownSchema({ newest: BRANCH_BOUND_RECEIPT_SCHEMA, record: value }) &&
    historyFieldFits({ carriedFrom: 3, record: value }) &&
    headBranchFieldFits({ record: value, recordedAt: BRANCH_BOUND_RECEIPT_SCHEMA }) &&
    deltaFieldFits({ record: value }) &&
    commentsFieldFits({ record: value }) &&
    unitLedgerFieldsFit({ record: value }) &&
    patchFieldFits({ record: value }) &&
    ["receiptId", "preparationId", "manifestSha256", "reviewId", "summary", "recordedAtIso"].every(
      (key) => typeof value[key] === "string",
    ) &&
    (value["reviewer"] === "codex" || value["reviewer"] === "claude-fallback") &&
    (value["verdict"] === "CLEAN" || value["verdict"] === "BROKEN") &&
    isManifest(value["manifest"]) &&
    manifestSchemaFits({ boundFrom: 7, record: value }) &&
    isSessionOrNull(value["preparedBy"]) &&
    isSessionOrNull(value["recordedBy"])
  );
}
