/**
 * The pass ledger's shapes and its one decoder: what a scan of the `codex_pass` rows answers, the shape of a pass id,
 * and the shallow check every reader applies to a record's exact text. The rows are read by `./passStorePort.ts`;
 * folding what the records mean is `./ledger.ts`.
 */

import { originRepositoryField } from "./originBinding.js";
import type { CodexArtifactRecord } from "./types.js";

/** What a scan found, including what it could not read. */
export interface LedgerScan {
  readonly records: readonly CodexArtifactRecord[];
  /**
   * Stored passes whose exact record will not decode.
   *
   * Reported rather than skipped, because silently dropping one makes a corrupt pass indistinguishable from a pass
   * that never ran — and "no passes ran" is precisely the false statement this ledger exists to prevent.
   */
  readonly unreadable: number;
}

/**
 * Whether a string has the shape every pass's artifact id has: a bare name, never a path.
 *
 * @param artifactId the candidate id, from a flag or a stored row
 * @returns true when it is one bare name of letters, digits, `_` and `-`, starting with a letter or digit
 */
export function isArtifactIdShape({ artifactId }: { artifactId: string }): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(artifactId);
}

/**
 * Whether an id could be a `codex_pass` key at all: a pass mints its id with `randomUUID`, and the column is `uuid`.
 *
 * Asked before a read, so an id that is no UUID answers "no such pass" rather than reaching Postgres, which would
 * refuse the cast and read as the store being down.
 *
 * @param artifactId the candidate id, from a flag or a citation
 * @returns true when it is a UUID in its canonical hyphenated form, either case
 */
export function isStoredPassIdShape({ artifactId }: { artifactId: string }): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(artifactId);
}

/**
 * Decode one record's text with the shallow check every reader applies, wherever the text came from.
 *
 * The check is deliberately shallow — enough to know the fields the ledger reads are present, not a full schema
 * validation, because these are records this repository's own pass writer produced.
 *
 * @param text the record's exact text
 * @returns the record, or `undefined` when the text is not JSON or lacks a field the ledger reads
 */
export function decodePassRecord({ text }: { text: string }): CodexArtifactRecord | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  return isRecordShaped(parsed) ? withValidatedOrigin({ record: parsed }) : undefined;
}

/**
 * The record with its `originRepository` kept only when it is a well-formed `owner/name` slug, so a malformed
 * binding reads as ABSENT — unable to re-prove a deleted checkout — and never as a match (`./originBinding.ts`).
 */
function withValidatedOrigin({ record }: { record: CodexArtifactRecord }): CodexArtifactRecord {
  const { originRepository, ...rest } = record;
  return { ...rest, ...originRepositoryField({ value: originRepository }) };
}

/** The fields the ledger actually reads, present and of the right kind. */
function isRecordShaped(value: unknown): value is CodexArtifactRecord {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const candidate = value as Partial<Record<keyof CodexArtifactRecord, unknown>>;
  return (
    typeof candidate.artifactId === "string" &&
    typeof candidate.createdAtIso === "string" &&
    typeof candidate.scope === "object" &&
    candidate.scope !== null &&
    typeof candidate.outcome === "object" &&
    candidate.outcome !== null
  );
}
