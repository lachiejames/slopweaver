/**
 * What `github pr review-prepare` says about an earlier review of the same description that was prepared and never
 * recorded.
 *
 * Why it exists: a unit carry reads only RECORDED receipts (`./descriptionReviewUnitCarry.ts`), so a review that ran
 * and was abandoned before `review-record` leaves nothing a later review can carry a unit's verdict from. Nothing said
 * so, and the next review re-judged every unit as if the earlier one had never happened. The notice is computed before
 * the new packet is written, so the packet being prepared never counts itself.
 *
 * "The same description" is the same repository with the same title, body and outgoing comments bytes, whatever the
 * evidence, change set or rules: those are exactly what a re-review after an evidence change keeps. A preparation is
 * unrecorded when no receipt is stored under its manifest. A store that cannot be read says so rather than staying
 * silent, and never refuses the prepare: the notice is advice, and the refusals sit in front of it.
 */
import { existsSync, readdirSync } from "node:fs";

import { REAP_TRASH_PREFIX } from "./descriptionReviewReapScan.js";
import { readEveryReceipt } from "./descriptionReviewReceiptListing.js";
import { preparationsDirectory, readPreparationRecord } from "./descriptionReviewStore.js";
import type {
  DescriptionReviewManifest,
  DescriptionReviewPreparation,
  DescriptionReviewReceipt,
  StoredDescriptionReviewPreparation,
} from "./descriptionReviewTypes.js";

/** Whether two manifests bind the same description: one repository, and the same title, body and comments bytes. */
function sameDescription({
  want,
  other,
}: {
  want: DescriptionReviewManifest;
  other: DescriptionReviewManifest;
}): boolean {
  return (
    want.repository === other.repository &&
    want.titleSha256 === other.titleSha256 &&
    want.bodySha256 === other.bodySha256 &&
    want.commentsSha256 === other.commentsSha256
  );
}

/**
 * The line naming every earlier preparation of this description no receipt was recorded for: none when there is none,
 * else one line with their count and the newest.
 *
 * @param want the manifest the new packet binds
 * @param preparations every preparation record the store holds, the new packet's not yet among them
 * @param recordedManifests the manifest digest every stored receipt is keyed by
 * @returns no line, or the one notice line
 */
export function unrecordedReviewNotice({
  want,
  preparations,
  recordedManifests,
}: {
  want: DescriptionReviewManifest;
  preparations: readonly StoredDescriptionReviewPreparation[];
  recordedManifests: ReadonlySet<string>;
}): readonly string[] {
  const unrecorded = preparations
    .filter((one) => sameDescription({ other: one.manifest, want }) && !recordedManifests.has(one.manifestSha256))
    .toSorted(
      (left, right) =>
        right.createdAtIso.localeCompare(left.createdAtIso) || right.preparationId.localeCompare(left.preparationId),
    );
  const newest = unrecorded[0];
  if (newest === undefined) {
    return [];
  }
  return [
    `description review: ${String(unrecorded.length)} earlier review(s) of this same description were prepared and ` +
      `never recorded, the newest ${newest.preparationId} at ${newest.createdAtIso}, so no unit's verdict can carry ` +
      "from them; a unit carry reads only a review `github pr review-record` recorded",
  ];
}

/**
 * The part of a stored receipt that places it: which packet it recorded, when, and on which repository and branch. A
 * receipt before schema 8 records no branch, so it never supersedes a preparation.
 */
export type ReceiptPlacement = Pick<DescriptionReviewReceipt, "manifestSha256" | "recordedAtIso"> & {
  readonly manifest: { readonly repository: string };
  readonly headBranch?: string;
};

/** What `review-prepare` does with each earlier unrecorded preparation on the branch it is preparing for. */
export interface BranchPreparationsToRecord {
  /** Recorded before the new packet, oldest first, so each one's carry reads the one before it. */
  readonly toRecord: readonly DescriptionReviewPreparation[];
  /**
   * Prepared no later than a receipt already recorded on the branch: recording one now would rank it as the newest
   * review, and the unit carry would read it ahead of the later review that really is newest.
   */
  readonly superseded: readonly DescriptionReviewPreparation[];
}

/**
 * The earlier preparations on one repository and head branch that no receipt records, split into those to record now
 * and those a later recorded receipt has superseded. Only a schema-11 preparation records its head branch, so only one
 * is selected; the branch matches exactly, case included, as the unit carry's own source does.
 *
 * Why it exists: measured over one day's store, all 18 BROKEN passes were left unrecorded and only the 4 CLEAN ones
 * kept, because a BROKEN receipt opens no write. The unit carry reads only recorded receipts, so no fresh pass ever had
 * a source and every pass re-judged every unit.
 *
 * @param preparations every preparation record the store holds, the new packet's not yet among them
 * @param receipts every stored receipt
 * @param repository the repository the new packet is for
 * @param headBranch the head branch the new packet is for
 * @returns the preparations to record, oldest first, and those superseded
 */
export function unrecordedBranchPreparations({
  preparations,
  receipts,
  repository,
  headBranch,
}: {
  preparations: readonly StoredDescriptionReviewPreparation[];
  receipts: readonly ReceiptPlacement[];
  repository: string;
  headBranch: string;
}): BranchPreparationsToRecord {
  const recorded = new Set(receipts.map((one) => one.manifestSha256));
  const newestOnBranch = receipts
    .filter((one) => one.headBranch === headBranch && one.manifest.repository === repository)
    .map((one) => one.recordedAtIso)
    .toSorted()
    .at(-1);
  const unrecorded = preparations
    .filter(
      (one): one is DescriptionReviewPreparation =>
        one.schemaVersion === 11 &&
        one.headBranch === headBranch &&
        one.manifest.repository === repository &&
        !recorded.has(one.manifestSha256),
    )
    .toSorted(
      (left, right) =>
        left.createdAtIso.localeCompare(right.createdAtIso) || left.preparationId.localeCompare(right.preparationId),
    );
  const isSuperseded = ({ one }: { one: DescriptionReviewPreparation }): boolean =>
    newestOnBranch !== undefined && one.createdAtIso.localeCompare(newestOnBranch) <= 0;
  return {
    superseded: unrecorded.filter((one) => isSuperseded({ one })),
    toRecord: unrecorded.filter((one) => !isSuperseded({ one })),
  };
}

/**
 * Every preparation record the store holds, with the ids of those that do not read.
 *
 * @param home the state home holding the preparations
 * @returns the readable preparations and the unreadable ids, both in sorted id order
 */
export function readStoredPreparations({ home }: { home: string }): {
  readonly preparations: readonly StoredDescriptionReviewPreparation[];
  readonly unreadable: readonly string[];
} {
  const directory = preparationsDirectory({ home });
  if (!existsSync(directory)) {
    return { preparations: [], unreadable: [] };
  }
  const preparations: StoredDescriptionReviewPreparation[] = [];
  const unreadable: string[] = [];
  for (const preparationId of readdirSync(directory).toSorted()) {
    if (preparationId.startsWith(REAP_TRASH_PREFIX)) {
      continue;
    }
    const record = readPreparationRecord({ home, preparationId });
    if (record.isErr()) {
      unreadable.push(preparationId);
      continue;
    }
    if (record.value !== undefined) {
      preparations.push(record.value);
    }
  }
  return { preparations, unreadable };
}

/**
 * Read the store and say whether an earlier review of this description went unrecorded. A preparation or receipt that
 * does not read is named as the reason the answer is unknown, never a refusal.
 *
 * @param home the state home holding the preparations and receipts
 * @param want the manifest the new packet binds
 * @returns the lines the prepare prints, empty when there is nothing to say
 */
export function readUnrecordedReviewNotice({
  home,
  want,
}: {
  home: string;
  want: DescriptionReviewManifest;
}): readonly string[] {
  const receipts = readEveryReceipt({ home });
  if (receipts.isErr()) {
    return [
      `description review: whether an earlier review of this description went unrecorded is unknown, because a ` +
        `stored receipt does not read (${receipts.error.message})`,
    ];
  }
  const directory = preparationsDirectory({ home });
  if (!existsSync(directory)) {
    return [];
  }
  const { preparations, unreadable } = readStoredPreparations({ home });
  const recordedManifests = new Set(receipts.value.receipts.map((one) => one.manifestSha256));
  return [
    ...unrecordedReviewNotice({ preparations, recordedManifests, want }),
    ...unreadablePreparationsNotice({ directory, unreadable }),
  ];
}

/**
 * How many unreadable preparation ids the notice names before it counts the rest. A long-lived store can hold hundreds
 * of preparations an older writer left that no longer read, and naming every one put a single line of hundreds of ids
 * on every prepare.
 */
export const UNREADABLE_PREPARATIONS_NAMED = 3;

/**
 * The line saying some preparation records do not read: none when every one read, else their count, the first
 * {@link UNREADABLE_PREPARATIONS_NAMED} ids in sorted order, and how many more there are.
 *
 * @param directory the preparations directory the ids sit under
 * @param unreadable every preparation id that did not read, sorted
 * @returns no line, or the one notice line
 */
export function unreadablePreparationsNotice({
  directory,
  unreadable,
}: {
  directory: string;
  unreadable: readonly string[];
}): readonly string[] {
  if (unreadable.length === 0) {
    return [];
  }
  const named = unreadable.slice(0, UNREADABLE_PREPARATIONS_NAMED).join(", ");
  const rest = unreadable.length - UNREADABLE_PREPARATIONS_NAMED;
  const listed = rest > 0 ? `${named} and ${String(rest)} more` : named;
  return [
    `description review: ${String(unreadable.length)} preparation record(s) under ${directory} do not read ` +
      `(${listed}), so an unrecorded earlier review of this description may go unnamed`,
  ];
}
