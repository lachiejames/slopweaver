/**
 * The dispatch register, folded into the three numbers `machine capacity --json` publishes and
 * `../../supervisor/loadDispatchGate.ts` judges a tick against.
 *
 * Its own module rather than a helper inside the capacity verb because TWO shells need exactly this fold —
 * `machine capacity` publishes it, `machine watch` decides against it — and two copies of a fold over the
 * same register is how two readers of one register end up disagreeing about what it says.
 *
 * ## Two counts, because an open row is not an investigation
 *
 * `open` is the truth about the register and is what a reader settles. `covering` is the subset that
 * seated a visible session, and it is the only one the gate may treat as an answer — a backed-off or
 * failed seat leaves an alert standing, so counting it as coverage silenced the gate on exactly the
 * reading that most needed it (review pass r2 `gate-cannot-be-satisfied-by-assertion`).
 *
 * ## A register that cannot be read is a refusal, never zeros
 *
 * A store refusal is returned as itself. `machine capacity --json` then prints no document at all, so the tick's
 * capacity capture is unreadable and the gate BLOCKS the tick (`../../supervisor/loadDispatchGate.ts`'s "a gate
 * that cannot see refuses too") — fail closed, and the refusal names the store rather than an empty register.
 */
import type { Result } from "#lib/result.js";

import { DISK_UNRELIEVED_SIGNATURE } from "./anomaly.js";
import { backoffFor } from "./backoff.js";
import { type DispatchBlock, type DispatchInvestigation, INVESTIGATIONS_SHOWN } from "./capacityRender.js";
import type { MachineDispatchStoreError } from "./dispatchErrors.js";
import type { DispatchRow } from "./dispatchRow.js";
import {
  coveringDispatches,
  type MachineDispatchPort,
  openDispatches,
  readDispatchRows,
  rowsForSignature,
} from "./dispatchStore.js";

/** What an empty register — or one with nothing open — reports. */
const NOTHING_OPEN: DispatchBlock = {
  backoffSeconds: 0,
  covering: 0,
  diskUnrelievedCovering: 0,
  investigations: [],
  investigationsOmitted: 0,
  open: 0,
  subject: "",
};

/**
 * The covering rows as the capacity document carries them: newest first, bounded, each with its board row.
 *
 * @param covering the open rows that seated a visible session, newest first
 * @returns the shown rows and how many were left out
 */
function investigationsOf({ covering }: { covering: readonly DispatchRow[] }): {
  readonly investigations: readonly DispatchInvestigation[];
  readonly investigationsOmitted: number;
} {
  const investigations = covering.slice(0, INVESTIGATIONS_SHOWN).flatMap((row): DispatchInvestigation[] => {
    if (row.seated.kind !== "seated") {
      return [];
    }
    return [
      {
        id: row.id,
        observedIso: row.observedIso,
        slug: row.seated.slug,
        subject: { label: row.subject.label, why: row.subject.why },
        triggers: row.triggers,
      },
    ];
  });
  return { investigations, investigationsOmitted: Math.max(0, covering.length - INVESTIGATIONS_SHOWN) };
}

/**
 * Read the register and fold it into the block a capacity document carries.
 *
 * @param dispatches the register's port
 * @param home the Slopweaver home the register lives under
 * @param nowIso the instant the backoff window is measured against
 * @returns the block, or the refusal — never zeros in its place (this module's header says why)
 */
export async function dispatchBlockFor({
  dispatches,
  home,
  nowIso,
}: {
  dispatches: MachineDispatchPort;
  home: string;
  nowIso: string;
}): Promise<Result<DispatchBlock, MachineDispatchStoreError>> {
  return (await readDispatchRows({ dispatches, home })).map((rows) => dispatchBlockOf({ nowIso, rows }));
}

/**
 * Fold the register's rows into the block a capacity document carries.
 *
 * @param rows every row in the register, newest observation first
 * @param nowIso the instant the backoff window is measured against
 * @returns the open and covering counts, the newest open subject, and the seconds until that signature may
 *   be re-seated
 */
export function dispatchBlockOf({ rows, nowIso }: { rows: readonly DispatchRow[]; nowIso: string }): DispatchBlock {
  const open = openDispatches({ rows });
  const newest = open[0];
  if (newest === undefined) {
    return NOTHING_OPEN;
  }
  const backoff = backoffFor({ nowIso, rows: rowsForSignature({ rows, signature: newest.signature }) });
  let backoffSeconds = 0;
  if (!backoff.maySeat && backoff.nextSeatIso !== undefined) {
    const remainingMs = Date.parse(backoff.nextSeatIso) - Date.parse(nowIso);
    if (Number.isFinite(remainingMs) && remainingMs > 0) {
      backoffSeconds = Math.round(remainingMs / 1000);
    }
  }
  const covering = coveringDispatches({ rows });
  return {
    backoffSeconds,
    covering: covering.length,
    // Both the signature AND the triggers must name the disk: the register is a ledger anything can append to, and
    // a row whose signature alone says disk while its triggers say CPU is not an investigation of the disk.
    diskUnrelievedCovering: covering.filter(
      (row) => row.signature === DISK_UNRELIEVED_SIGNATURE && row.triggers.includes("disk-unrelieved"),
    ).length,
    ...investigationsOf({ covering }),
    open: open.length,
    subject: newest.subject.label,
  };
}
