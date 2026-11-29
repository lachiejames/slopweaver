/**
 * Whether a store's guard phase is the one this code would apply — the pure half. Nothing here connects to anything.
 *
 * The guard phase (`./migrate.ts` `postMigrationStatements`) is the triggers, functions, enum labels and grants no
 * migration file carries. A landing that changes only those statements leaves the migration journal reading `current`,
 * which is how one landing shipped the Queue's 21 notify triggers to a store that never got them: no verb re-ran
 * the guards, `store verify` read clean, and the console's store listener sat down until a hand-run `store push`.
 *
 * Two checks close that, and each catches what the other cannot:
 *
 * - **The receipt.** The apply records a fingerprint of the exact ordered statements it ran
 *   (`./schema/guardPhase.ts`). A receipt that is missing or names other statements means the store's guard phase
 *   predates this code: a changed function body or grant shows here, though no trigger name moved.
 * - **The catalog.** Every declared trigger must be present and fire in its declared mode. A matching receipt does
 *   not prove a trigger was not dropped or disabled since, so the receipt is never read as attesting the catalog.
 *
 * Neither deparses a live function body, so a function edited by hand after a clean apply still reads clean; that
 * residue is stated in `docs/store/lifecycle-and-schema.md`.
 */
import { sha256Text } from "#lib/hash.js";

import type { VerifyFinding } from "./lifecycleCore.js";
import { GUARD_PHASE_RECEIPT_ID } from "./schema/guardPhase.js";
import { IMPORT_STAGING_TRIGGERS } from "./schema/importStaging.js";
import { QUEUE_CHANGE_TRIGGERS } from "./schema/queueChangeNotify.js";
import { SOURCE_ROW_PRESENCE_TRIGGER } from "./schema/sourceRows.js";
import { STEER_MEASUREMENT_TRIGGERS } from "./schema/steerMeasurements.js";

/**
 * How a declared trigger must fire. `always` is `enable always`, the shape every guard installed in one `do` block
 * takes so a session in replica mode cannot slip past it; `enabled` is Postgres's default origin mode, which the
 * deferred source-row constraint trigger has always had, and `always` satisfies too.
 */
type GuardTriggerMode = "always" | "enabled";

/** One trigger the guard phase installs. */
export interface DeclaredGuardTrigger {
  readonly table: string;
  readonly name: string;
  readonly mode: GuardTriggerMode;
}

/** One trigger as `pg_trigger` reports it: its table, its name, and `tgenabled` (`O`, `A`, `R` or `D`). */
export interface LiveGuardTrigger {
  readonly table: string;
  readonly name: string;
  readonly enabled: string;
}

/** What a store holds of its guard phase. */
export interface LiveGuardPhase {
  /** The receipt's fingerprint, `undefined` when the store has no receipt or no receipt table. */
  readonly fingerprint: string | undefined;
  /** Every non-internal trigger on a `public` table. */
  readonly triggers: readonly LiveGuardTrigger[];
}

/**
 * Every trigger the guard phase installs, in the order it installs them.
 *
 * @returns the source-row presence trigger, then the staging, steer-measurement and Queue notify triggers
 */
export function declaredGuardTriggers(): readonly DeclaredGuardTrigger[] {
  return [
    { mode: "enabled", name: SOURCE_ROW_PRESENCE_TRIGGER, table: "content" },
    ...IMPORT_STAGING_TRIGGERS.map(({ table, name }) => ({ mode: "always" as const, name, table })),
    ...STEER_MEASUREMENT_TRIGGERS.map(({ table, name }) => ({ mode: "always" as const, name, table })),
    ...QUEUE_CHANGE_TRIGGERS.map(({ table, name }) => ({ mode: "always" as const, name, table })),
  ];
}

/**
 * The fingerprint of an ordered list of statements: framed as one JSON array, so `["ab", "c"]` and `["a", "bc"]`
 * never collide, and order counts.
 *
 * @param statements the guard phase's statements, in the order the apply runs them
 * @returns `sha256:<64 lowercase hex>`
 */
export function guardPhaseFingerprint({ statements }: { statements: readonly string[] }): string {
  return sha256Text({ text: JSON.stringify(statements) });
}

/**
 * What a `tgenabled` value means, in words a finding can say; a value Postgres does not document is quoted as-is.
 *
 * @param enabled the trigger's `tgenabled`
 * @returns how the trigger fires
 */
function firesWord({ enabled }: { enabled: string }): string {
  switch (enabled) {
    case "A":
      return "always";
    case "D":
      return "never (disabled)";
    case "O":
      return "in origin mode only";
    case "R":
      return "in replica mode only";
    default:
      return `with tgenabled '${enabled}'`;
  }
}

/**
 * Whether a live trigger fires the way its declaration says.
 *
 * @param mode the declared mode
 * @param enabled the live `tgenabled`
 * @returns true for `A` always, and for `O` too when origin mode is all that is declared
 */
function firesAsDeclared({ mode, enabled }: { mode: GuardTriggerMode; enabled: string }): boolean {
  return enabled === "A" || (mode === "enabled" && enabled === "O");
}

/**
 * Every way a store's guard phase disagrees with this code's: the receipt first, then each declared trigger that is
 * absent or fires in another mode, in declaration order. A live trigger nothing declares is not a finding, as a
 * retired one may stand.
 *
 * @param expectedFingerprint the fingerprint of the statements this code's guard phase runs
 * @param declared the triggers this code's guard phase installs
 * @param live what the store holds
 * @returns the findings, each naming `slopweaver store push`; empty when the guard phase is current
 */
export function guardPhaseFindings({
  expectedFingerprint,
  declared,
  live,
}: {
  expectedFingerprint: string;
  declared: readonly DeclaredGuardTrigger[];
  live: LiveGuardPhase;
}): readonly VerifyFinding[] {
  const receipt: readonly VerifyFinding[] =
    live.fingerprint === expectedFingerprint ? [] : [{ kind: "guard", message: receiptMessage({ live }) }];
  const byKey = new Map(live.triggers.map((trigger) => [`${trigger.table}.${trigger.name}`, trigger.enabled]));
  const triggers = declared.flatMap((trigger): readonly VerifyFinding[] => {
    const enabled = byKey.get(`${trigger.table}.${trigger.name}`);
    if (enabled === undefined) {
      return [
        {
          kind: "trigger",
          message: `trigger "${trigger.name}" on "${trigger.table}" is declared and absent; \`slopweaver store push\` installs it`,
        },
      ];
    }
    if (firesAsDeclared({ enabled, mode: trigger.mode })) {
      return [];
    }
    const fires = firesWord({ enabled });
    const wanted = trigger.mode === "always" ? "always" : "in origin mode or always";
    return [
      {
        kind: "trigger",
        message: `trigger "${trigger.name}" on "${trigger.table}" fires ${fires}, declared to fire ${wanted}; \`slopweaver store push\` resets it`,
      },
    ];
  });
  return [...receipt, ...triggers];
}

/**
 * The receipt finding's words.
 *
 * @param live what the store holds
 * @returns why the receipt does not match, naming the command that applies this code's guard phase
 */
function receiptMessage({ live }: { live: LiveGuardPhase }): string {
  if (live.fingerprint === undefined) {
    return "the guard phase has no receipt, so this store's guard triggers, functions and grants may predate this code; `slopweaver store push` applies them";
  }
  return `the guard phase was last applied from other statements (receipt ${live.fingerprint.slice(0, 19)}…), so this code's guard triggers, functions and grants are owed; \`slopweaver store push\` applies them`;
}

/**
 * The statement that removes the receipt, run when a guard statement fails so the store reads behind.
 *
 * @returns the statement
 */
export function clearGuardReceiptStatement(): string {
  return `delete from public.store_guard_phase where phase = '${GUARD_PHASE_RECEIPT_ID}'`;
}

/** The one shape a fingerprint has, which the receipt table's CHECK repeats. */
const FINGERPRINT_SHAPE = /^sha256:[0-9a-f]{64}$/u;

/**
 * The statement that records the receipt, run after the guard phase's last statement succeeds. The fingerprint is
 * spliced into the SQL, so any other shape throws here rather than reaching the database.
 *
 * @param fingerprint the fingerprint of the statements just run, `sha256:<64 lowercase hex>`
 * @returns the statement
 */
export function recordGuardReceiptStatement({ fingerprint }: { fingerprint: string }): string {
  if (!FINGERPRINT_SHAPE.test(fingerprint)) {
    throw new Error(`a guard-phase fingerprint is sha256:<64 lowercase hex>, never ${JSON.stringify(fingerprint)}`);
  }
  return `insert into public.store_guard_phase (phase, fingerprint) values ('${GUARD_PHASE_RECEIPT_ID}', '${fingerprint}')
      on conflict (phase) do update set fingerprint = excluded.fingerprint, applied_at = now()`;
}

/** The one line {@link parseLandedGuardFingerprint} reads a fingerprint from. */
const FINGERPRINT_LITERAL = /^export const LANDED_GUARD_PHASE_FINGERPRINT = "(sha256:[0-9a-f]{64})";$/gmu;

/**
 * The fingerprint a landed copy of `./guardPhaseFingerprint.ts` carries, read as text, so a ref's guard phase is
 * known without running another checkout's code.
 *
 * @param text the file's contents at the landed ref
 * @returns the one fingerprint it declares, or `undefined` when it declares none or more than one
 */
export function parseLandedGuardFingerprint({ text }: { text: string }): string | undefined {
  const found = [...text.matchAll(FINGERPRINT_LITERAL)].map((match) => match[1]!);
  return found.length === 1 ? found[0] : undefined;
}
