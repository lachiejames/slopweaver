/**
 * A finding a failed firing OWES the board: the exact `handover register` argv that did not land, kept in the store's
 * `recipe-finding-debts` register (`./findingDebtPort.ts`, one row per finding slug) until a row by that slug is on
 * the board. The retired `$SLOPWEAVER_HOME/live/recipe/finding-debt/` directory is imported once
 * (`./findingDebtHomeImport.ts`) and never read again.
 *
 * ## Why a durable record, and not a released hold or a diagnostic
 *
 * A held row whose finding never registered stands on a slug no board row carries, and no supervisor tick reads a
 * held recipe — so the breakage is invisible. Taking the hold back off instead lets a `write` or `read-write`
 * recipe run its effect again on a firing nobody has looked at, which the exactly-once contract forbids. And a
 * diagnostic is gone the moment the process exits. So the hold stays and the OBLIGATION persists: one row per slug,
 * which `automation run-due` retries on every tick and clears only once the board holds a row by that slug
 * (`../../cli/commands/automation/findingDebtRetry.ts`). The same record covers a failure beneath the owner's own
 * hold, which names no finding and so leaves nothing else behind.
 *
 * ## The board, not the exit code, says whether the finding landed
 *
 * `handover register` creates the row and THEN mirrors it, and a mirror failure exits non-zero over a row that
 * is already there. So every reader asks {@link findingOnBoard}, and a readable row clears the debt whatever any
 * exit code said. One that is there but will not read does NOT clear it: the hold reads the row the same way and
 * stands on it, so the debt keeps failing every tick, naming the slug, until somebody repairs the row.
 *
 * ## A row that will not read is named, never skipped
 *
 * The register stores each row as the JSON it was handed and decodes it here, so a row this build cannot read as a
 * debt — a retired file that was torn, renamed or hand-edited, imported as-is — is named in `unread` beside the debts
 * that did read, and can still be replaced or cleared by its revision.
 */
import { isRecord } from "#lib/parsers.js";
import type { Result } from "#lib/result.js";

import { readDerivedRowState } from "../../handover/rowState.js";
import { isSafeSlug } from "../../handover/runStore.js";
import { stateHomePaths } from "../../stateHome.js";
import type { RecipeError } from "./errors.js";
import type { FindingDebtPort } from "./findingDebtPort.js";

/** One owed finding: the row it is for, and the argv that registers it. */
export interface FindingDebt {
  /** The finding's slug — also the row's key. */
  readonly finding: string;
  /** The recipe whose failure owes it. */
  readonly recipeId: string;
  /** The exact `handover register` argv, `--home` included. */
  readonly argv: readonly string[];
  /** When the registration first failed. */
  readonly recordedIso: string;
}

/** What one read of the register found. */
export interface FindingDebts {
  readonly debts: readonly FindingDebt[];
  /** The keys of rows that would not read as a debt — named, never skipped silently. */
  readonly unread: readonly string[];
}

/**
 * Why a finding is still not on the board after a `handover register` — its own failure, or, when it exited 0, a
 * registrar that reported success and wrote nothing.
 *
 * @param exited why the register failed, or `null` when it exited 0
 * @returns the reason a report line carries
 */
export function whyNotOnBoard({ exited }: { readonly exited: string | null }): string {
  if (exited !== null) {
    return exited;
  }
  return "handover register exited 0 and still no row by that slug is on the board";
}

/**
 * Whether the board holds a READABLE row by this slug, live or archived — the one test of whether a finding landed.
 *
 * It asks `readDerivedRowState` (`../../handover/rowState.ts`) — the exact read the failure hold lifts on
 * (`./failureHoldStore.ts`) — so the two can never disagree: the doc by exact slug, live or archived, AND its run
 * journal, whole. Archived counts: a finding fixed and archived before a retry has landed, and registering its slug
 * again would resurrect finished work. A row that does not read whole — a directory or another slug's doc at the
 * path, a journal line that will not decode — has NOT landed: the hold cannot read it either, so it stands, and the
 * debt stays owed and fails every tick rather than calling a row nobody can seat filed.
 *
 * @param home the state home whose board to look on
 * @param finding the slug
 * @returns `true` only when a row by that exact slug reads whole
 */
export function findingOnBoard({ home, finding }: { readonly home: string; readonly finding: string }): boolean {
  if (!isSafeSlug({ slug: finding })) {
    return false;
  }
  const paths = stateHomePaths({ home });
  return readDerivedRowState({ handoverDir: paths.handovers, runsDir: paths.runs, slug: finding }).isOk();
}

/**
 * Record one owed finding, replacing any earlier record of the same slug.
 *
 * @param home the state home whose store holds the register
 * @param debt what is owed
 * @param findingDebts the register's port
 * @returns nothing, or why it did not write
 */
export async function recordFindingDebt({
  home,
  debt,
  findingDebts,
}: {
  readonly home: string;
  readonly debt: FindingDebt;
  readonly findingDebts: FindingDebtPort;
}): Promise<Result<void, RecipeError>> {
  return findingDebts.record({ debt, home });
}

/**
 * Every owed finding, in slug order, with the rows that would not read as one.
 *
 * @param home the state home whose store holds the register
 * @param findingDebts the register's port
 * @returns the debts and the unread keys, or why the register could not be read at all
 */
export async function readFindingDebts({
  home,
  findingDebts,
}: {
  readonly home: string;
  readonly findingDebts: FindingDebtPort;
}): Promise<Result<FindingDebts, RecipeError>> {
  return findingDebts.readAll({ home });
}

/**
 * Remove one owed finding, once the board holds its row.
 *
 * @param home the state home whose store holds the register
 * @param finding the slug whose debt is paid
 * @param findingDebts the register's port
 * @returns nothing, or why it did not remove
 */
export async function clearFindingDebt({
  home,
  finding,
  findingDebts,
}: {
  readonly home: string;
  readonly finding: string;
  readonly findingDebts: FindingDebtPort;
}): Promise<Result<void, RecipeError>> {
  return findingDebts.clear({ finding, home });
}

/**
 * Decode one stored row as a debt filed under `key`, or `null` when it is not one — a field missing or mistyped, or a
 * debt naming a finding other than its own key.
 *
 * @param key the row's key, the finding slug it was filed under
 * @param value the stored JSON
 * @returns the debt, or `null`
 */
export function decodeFindingDebt({ key, value }: { key: string; value: unknown }): FindingDebt | null {
  if (!isRecord(value)) {
    return null;
  }
  const { argv, finding, recipeId, recordedIso } = value;
  if (!Array.isArray(argv)) {
    return null;
  }
  const args = argv.filter((arg): arg is string => typeof arg === "string");
  const fieldsOk = typeof finding === "string" && typeof recipeId === "string" && typeof recordedIso === "string";
  if (args.length !== argv.length || !fieldsOk || finding !== key) {
    return null;
  }
  return { argv: args, finding, recipeId, recordedIso };
}
