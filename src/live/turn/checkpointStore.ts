/**
 * Reading and writing one ask's CHECKPOINT SET — the effectful half of `./checkpoint.ts`, whose header carries the
 * measured turn this exists for.
 *
 * The set has two halves and they live in two places, on purpose:
 *
 * - The DRAFTS: `slack-checkpoint-drafts` rows (key `<askKey>/draft-<digest>.json`, the worker's own bytes) ordered by
 *   the `slack-checkpoint-log` stream of the ask. A draft is stored the moment `turn resume --answer` accepts one,
 *   because that is the single gate every worker passes and the only moment the bytes are known-good.
 * - The VERDICTS: `slack-review-verdicts` rows (`./reviewStore.ts`), already written as each round produces one. What
 *   this module adds is the enumeration, over the stored names, through the pure `checkpointRounds`.
 *
 * A fresh session is told PATHS to open, so {@link materialiseCheckpointSet} writes the latest draft and every round's
 * verdict into the ask's drop (`./turnDrop.ts`) — working copies, rebuildable from the rows.
 *
 * ## Why a failed checkpoint write must not fail the validate
 *
 * `writeDraftCheckpoint` is called from the middle of `turn resume --answer`, whose job is to tell a worker whether its
 * answer is sound. A checkpoint is insurance against a session dying later; refusing a valid answer because the
 * insurance could not be filed would turn a store hiccup into the very outcome this module exists to prevent. So it
 * answers a `Result` and its caller states the failure without blocking on it.
 */
import { dirname, join } from "node:path";

import { err, ok, type Result } from "#lib/result.js";

import { parseReviewVerdictText } from "../../admit/reviewVerdictFile.js";
import { logger } from "../../lib/logger.js";
import type { AskIdentity } from "../ask/identity.js";
import {
  type CheckpointRoundVerdict,
  type CheckpointSet,
  checkpointRounds,
  type DraftCheckpoint,
  parseDraftRow,
  resumingFromCheckpointDetail,
} from "./checkpoint.js";
import { currentGenerationDispatchRecord, type DispatchStores } from "./dispatchStore.js";
import { type ReviewStores, readReviewRecord } from "./reviewStore.js";
import { materialiseInDrop } from "./turnDrop.js";
import type { TurnRecordError, TurnStoreError } from "./turnRecordErrors.js";
import {
  askKeyOf,
  keyedRowsWithPrefix,
  ledgerStreamText,
  type StreamText,
  type TurnKeyedOps,
  type TurnLedgerOps,
} from "./turnRecordStore.js";

/** The log row layout version. Bump only alongside a reader that understands both. */
const CHECKPOINT_LOG_SCHEMA_VERSION = 1;

/** The drop subdirectory a checkpoint set is materialised into for a fresh session to open. */
const CHECKPOINT_DROP = "checkpoint";

/** One stored draft: its file name, its bytes and when the row was last written. */
interface StoredDraft {
  readonly fileName: string;
  readonly text: string;
  readonly updatedAt: Date;
}

/** The drafts and their ordering log, one ask at a time. */
export interface CheckpointPort {
  /** Store the draft's bytes (an unchanged draft re-validated is a no-op), then append the row that orders it. */
  readonly writeDraft: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
    readonly text: string;
    readonly row: DraftCheckpoint;
  }) => Promise<Result<void, TurnRecordError>>;
  /** Every draft row of the ask. */
  readonly drafts: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
  }) => Promise<Result<readonly StoredDraft[], TurnRecordError>>;
  /** The ask's log stream as the text its file held. */
  readonly logText: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
  }) => Promise<Result<StreamText, TurnRecordError>>;
}

/** The stores a checkpoint set is read through. */
export interface CheckpointStores {
  readonly checkpoints: CheckpointPort;
  readonly reviews: ReviewStores["reviews"];
}

/**
 * The name one draft's bytes are stored under — its own digest, so re-validating an unchanged draft rewrites nothing.
 *
 * @param digest the `sha256:<hex>` digest of the draft
 * @returns the name
 */
export function draftFileName({ digest }: { digest: string }): string {
  return `draft-${digest.replace(/[^A-Za-z0-9]+/gu, "-")}.json`;
}

/**
 * A stored draft document's text, or undefined when the row holds none.
 *
 * @param value the stored document
 * @returns the text
 */
function draftText({ value }: { value: unknown }): string | undefined {
  const text: unknown = typeof value === "object" && value !== null ? Reflect.get(value, "text") : undefined;
  return typeof text === "string" ? text : undefined;
}

/**
 * The checkpoint port over the drafts register and the log ledger.
 *
 * @param drafts the `slack-checkpoint-drafts` register's operations
 * @param log the `slack-checkpoint-log` ledger's operations
 * @returns the port
 */
export function checkpointPortOver({ drafts, log }: { drafts: TurnKeyedOps; log: TurnLedgerOps }): CheckpointPort {
  return {
    drafts: async ({ home, identity }) => {
      const rows = await keyedRowsWithPrefix({ home, keyPrefix: `${askKeyOf({ identity })}/`, register: drafts });
      return rows.map((stored) =>
        stored.flatMap((row) => {
          const text = draftText({ value: row.document });
          const fileName = row.key.slice(row.key.indexOf("/") + 1);
          return text === undefined ? [] : [{ fileName, text, updatedAt: row.updatedAt }];
        }),
      );
    },
    logText: ({ home, identity }) => ledgerStreamText({ home, ledger: log, stream: askKeyOf({ identity }) }),
    writeDraft: async ({ home, identity, text, row }) => {
      const askKey = askKeyOf({ identity });
      const stored = await drafts.insertIfAbsent({ document: { text }, home, key: `${askKey}/${row.draftFile}` });
      if (stored.isErr() && stored.error.code !== "TURN_RECORD_ALREADY_EXISTS") {
        return err(stored.error);
      }
      const line = JSON.stringify({ ...row, schemaVersion: CHECKPOINT_LOG_SCHEMA_VERSION });
      const appended = await log.append({ home, line, stream: askKey, uniqueKey: undefined });
      return appended.isErr() ? err(appended.error) : ok(undefined);
    },
  };
}

/**
 * Record one validated draft into the ask's record set: the bytes, then the log row that orders them. The bytes FIRST,
 * so a log row never names a draft that is not stored yet. Stored as the worker's own TEXT rather than a re-serialised
 * object: a later session hands the bytes straight back to `turn resume --answer` and must get the same digest.
 *
 * @param answerText the draft's bytes, exactly as the worker wrote them
 * @param askIdentity the exact ask
 * @param atIso when validate accepted it
 * @param digest the `sha256:<hex>` digest the review round will bind to
 * @param dispatchId the dispatch this draft was written under
 * @param home the resolved state home
 * @param leaseExpiresAt the generation token a later session compares itself against
 * @param turnRecords the checkpoint port
 * @returns the draft's name, or the refusal
 */
export async function writeDraftCheckpoint({
  answerText,
  askIdentity,
  atIso,
  digest,
  dispatchId,
  home,
  leaseExpiresAt,
  turnRecords,
}: {
  answerText: string;
  askIdentity: AskIdentity;
  atIso: string;
  digest: string;
  dispatchId: string;
  home: string;
  leaseExpiresAt: string;
  turnRecords: { readonly checkpoints: CheckpointPort };
}): Promise<Result<string, TurnRecordError>> {
  const draftFile = draftFileName({ digest });
  const written = await turnRecords.checkpoints.writeDraft({
    home,
    identity: askIdentity,
    row: { answerDigest: digest, dispatchId, draftFile, leaseExpiresAt, recordedAtIso: atIso },
    text: answerText,
  });
  return written.map(() => draftFile);
}

/**
 * Every draft one ask checkpointed, oldest first, read off its own log. A row whose draft is not stored is DROPPED
 * rather than reported — the block a fresh session reads names a draft it is told to open — and an unparseable row is
 * dropped for the same reason: a log written by more than one process has malformed lines as an ordinary state.
 *
 * @param askIdentity the exact ask
 * @param home the resolved state home
 * @param turnRecords the checkpoint port
 * @returns the drafts with their bytes, oldest first, or the outage
 */
export async function readDraftCheckpoints({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: { readonly checkpoints: CheckpointPort };
}): Promise<Result<readonly (DraftCheckpoint & { readonly text: string })[], TurnRecordError>> {
  const log = await turnRecords.checkpoints.logText({ home, identity: askIdentity });
  if (log.isErr()) {
    return err(log.error);
  }
  const drafts = await turnRecords.checkpoints.drafts({ home, identity: askIdentity });
  if (drafts.isErr()) {
    return err(drafts.error);
  }
  const textOf = new Map(drafts.value.map((draft) => [draft.fileName, draft.text]));
  return ok(
    log.value.text
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => parseDraftRow({ line }))
      .flatMap((row) => {
        const text = row === undefined ? undefined : textOf.get(row.draftFile);
        return row === undefined || text === undefined ? [] : [{ ...row, text }];
      }),
  );
}

/**
 * Every review round one ask spent, oldest first, each with its verdict already read. The ordering is
 * `./checkpoint.ts`'s `checkpointRounds`, pure over the stored verdict names (the names the files had). A round whose
 * verdict will not parse is KEPT with an `undefined` verdict: "there was a round here and its finding is unreadable"
 * is a different instruction to a fresh session than "there was no round".
 *
 * @param askIdentity the exact ask
 * @param home the resolved state home
 * @param turnRecords the review port
 * @returns the rounds, oldest first, or the outage
 */
export async function readCheckpointRounds({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: ReviewStores;
}): Promise<Result<readonly (CheckpointRoundVerdict & { readonly text: string })[], TurnRecordError>> {
  const verdicts = await turnRecords.reviews.verdicts({ askKey: askKeyOf({ identity: askIdentity }), home });
  if (verdicts.isErr()) {
    return err(verdicts.error);
  }
  const record = await readReviewRecord({ askIdentity, home, turnRecords });
  if (record.isErr()) {
    return err(record.error);
  }
  const standing =
    record.value === undefined
      ? undefined
      : { reviewer: record.value.reviewer.sessionId, spawnedAt: record.value.spawnedAt };
  const textOf = new Map(verdicts.value.map((file) => [file.fileName, file.document]));
  const rounds = checkpointRounds({ entries: [...textOf.keys()], standing });
  return ok(
    rounds.map((round) => {
      const text = textOf.get(round.file)!;
      const verdict = parseReviewVerdictText({ path: round.file, text });
      return { round, text, verdict: verdict.isOk() ? verdict.value : undefined };
    }),
  );
}

/**
 * Everything one ask's record set can still prove about a turn that did not finish.
 *
 * @param askIdentity the exact ask
 * @param home the resolved state home
 * @param turnRecords the checkpoint and review ports
 * @returns the drafts and the rounds, each oldest first, or the outage
 */
export async function readCheckpointSet({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: CheckpointStores;
}): Promise<Result<CheckpointSet, TurnRecordError>> {
  const drafts = await readDraftCheckpoints({ askIdentity, home, turnRecords });
  if (drafts.isErr()) {
    return err(drafts.error);
  }
  const rounds = await readCheckpointRounds({ askIdentity, home, turnRecords });
  if (rounds.isErr()) {
    return err(rounds.error);
  }
  return ok({ drafts: drafts.value, rounds: rounds.value });
}

/**
 * Write the latest draft and every round's verdict into the ask's drop, so the block a fresh session reads names files
 * it can open. Working copies: the rows stay the record.
 *
 * @param askIdentity the exact ask
 * @param home the resolved state home
 * @param turnRecords the checkpoint and review ports
 * @returns the set, and the drop directory its draft and verdict names resolve under, or the refusal
 */
export async function materialiseCheckpointSet({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: CheckpointStores;
}): Promise<Result<{ readonly set: CheckpointSet; readonly dir: string | undefined }, TurnRecordError>> {
  const drafts = await readDraftCheckpoints({ askIdentity, home, turnRecords });
  if (drafts.isErr()) {
    return err(drafts.error);
  }
  const rounds = await readCheckpointRounds({ askIdentity, home, turnRecords });
  if (rounds.isErr()) {
    return err(rounds.error);
  }
  const set: CheckpointSet = { drafts: drafts.value, rounds: rounds.value };
  const latest = drafts.value.at(-1);
  const files = [
    ...(latest === undefined ? [] : [{ name: latest.draftFile, text: latest.text }]),
    ...rounds.value.map((entry) => ({ name: entry.round.file, text: entry.text })),
  ];
  let dir: string | undefined;
  for (const file of files) {
    const placed = materialiseInDrop({
      home,
      identity: askIdentity,
      name: join(CHECKPOINT_DROP, file.name),
      text: file.text,
    });
    if (placed.isErr()) {
      return err(placed.error);
    }
    dir = dirname(placed.value);
  }
  return ok({ dir, set });
}

/**
 * The card's resuming sentence for one ask, or `undefined` when this turn is not inheriting anything. Both halves are
 * durable facts — the current dispatch record's lease and the lease each checkpointed draft was written under — so the
 * line cannot age into a lie the way a mechanical `now:` line did.
 *
 * @param askIdentity the exact ask
 * @param home the resolved state home
 * @param stores the turn records and the ask ledgers
 * @returns the sentence, `undefined`, or the first store's refusal
 */
export async function checkpointCardLine({
  askIdentity,
  home,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  stores: DispatchStores & { readonly turnRecords: CheckpointStores };
}): Promise<Result<string | undefined, TurnStoreError>> {
  const record = await currentGenerationDispatchRecord({ askIdentity, home, stores });
  if (record.isErr() || record.value === undefined) {
    return record.map(() => undefined);
  }
  const set = await readCheckpointSet({ askIdentity, home, turnRecords: stores.turnRecords });
  if (set.isErr()) {
    return err(set.error);
  }
  return ok(resumingFromCheckpointDetail({ currentLease: record.value.leaseExpiresAt, set: set.value }));
}

/**
 * Checkpoint a draft and say so, without ever failing the validate that called it — see this module's header.
 *
 * @param answerText the draft's bytes, exactly as the worker wrote them
 * @param askIdentity the exact ask
 * @param atIso when validate accepted it
 * @param digest the `sha256:<hex>` digest the review round will bind to
 * @param dispatchId the dispatch this draft was written under
 * @param home the resolved state home
 * @param leaseExpiresAt the generation token a later session compares itself against
 * @param turnRecords the checkpoint port
 */
export async function checkpointDraftBestEffort({
  answerText,
  askIdentity,
  atIso,
  digest,
  dispatchId,
  home,
  leaseExpiresAt,
  turnRecords,
}: {
  answerText: string;
  askIdentity: AskIdentity;
  atIso: string;
  digest: string;
  dispatchId: string;
  home: string;
  leaseExpiresAt: string;
  turnRecords: { readonly checkpoints: CheckpointPort };
}): Promise<void> {
  const written = await writeDraftCheckpoint({
    answerText,
    askIdentity,
    atIso,
    digest,
    dispatchId,
    home,
    leaseExpiresAt,
    turnRecords,
  });
  if (written.isErr()) {
    logger.error({ msg: `could not checkpoint this draft into the ask's record set: ${written.error.message}` });
    return;
  }
  logger.out({ line: `checkpointed this draft as ${written.value} — a session that dies now does not lose it` });
}
