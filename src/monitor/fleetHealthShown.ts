/**
 * The fleet-health note's memory: what the last posted `fleet-unhealthy` card showed, so the next pass can say what
 * CHANGED and hold a note with nothing new (`./fleetHealthDelta.ts`).
 *
 * Kept in the `hand-fleet-health-shown` register (`./fleetHealthShownStore.ts`). The hand register itself cannot carry
 * it: a card's rows are prose on the card, and parsing its own sentences back into a set is the drift this repository
 * refuses elsewhere. So the pass hands the shell the set on the subject (`MonitorSubject.fleet.shown`), and the shell
 * writes it only after the card was really POSTED.
 *
 * ## Written only under `--fire`, and forgotten when the fleet reads clear
 *
 * `tick close`'s gate rehearses the same pass and must never move the memory, or a rehearsal would swallow the
 * news the next firing pass owes the owner. A `clear` reading forgets it, so a fleet that recovered and broke again
 * is news even when the same rows break.
 *
 * The retired `hand-steps/fleet-health-shown.json` is read here ({@link readFleetHealthShown}) by one caller only: the
 * register's one-time import. Nothing writes it.
 */
import { readFileIfPresent } from "../atlas/atlasFile.js";
import { errorMessage } from "../lib/errorMessage.js";
import { isRecord } from "../lib/parsers.js";
import { safeJsonParse } from "../lib/safeJson.js";
import { stateHomePaths } from "../stateHome.js";

import type { FleetHealthShownPort } from "./fleetHealthShownStore.js";
import type { PassOutcome } from "./pass.js";
import type { PassAction } from "./passSettle.js";
import type { FleetHealthShown } from "./types.js";

/** The monitor whose memory this is. */
const FLEET_MONITOR = "fleet-unhealthy";

/**
 * A remembered note, checked — or `undefined` when the value is not one.
 *
 * @param value the parsed file
 * @returns the memory, or `undefined`
 */
export function shownOf({ value }: { value: unknown }): FleetHealthShown | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { botDown, broken, shownIso, signals } = value;
  if (typeof shownIso !== "string" || Number.isNaN(Date.parse(shownIso)) || typeof botDown !== "boolean") {
    return undefined;
  }
  if (!isStringList(broken) || !isStringList(signals)) {
    return undefined;
  }
  const yours = shownYours({ value: value["yours"] });
  if (yours === undefined) {
    return undefined;
  }
  return { botDown, broken: broken.toSorted(), shownIso, signals, yours };
}

/**
 * The rows a remembered note said need the owner. A memory written before the note carried buttons has no such field, and
 * that note showed none — so absent is the empty list by what was on the owner's screen, while a field present and malformed
 * is no memory at all.
 */
function shownYours({ value }: { value: unknown }): readonly string[] | undefined {
  if (value === undefined) {
    return [];
  }
  if (!isStringList(value)) {
    return undefined;
  }
  return value.toSorted();
}

/** Whether a value is an array of strings. */
function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/**
 * Read the retired memory file — the register's one-time import's source, and nothing else's.
 *
 * @param home the Slopweaver home
 * @returns the memory (`undefined` when none was remembered) and, when the file would not read, why
 */
export function readFleetHealthShown({ home }: { home: string }): {
  readonly shown: FleetHealthShown | undefined;
  readonly problem: string | undefined;
} {
  const path = stateHomePaths({ home }).fleetHealthShownJson;
  const raw = readFileIfPresent({ path });
  if (raw.isErr()) {
    return { problem: `the last note's memory ${path} would not read: ${raw.error.join("; ")}`, shown: undefined };
  }
  if (raw.value === null) {
    return { problem: undefined, shown: undefined };
  }
  let decoded: unknown;
  try {
    decoded = safeJsonParse({ label: path, text: raw.value });
  } catch (cause) {
    return {
      problem: `the last note's memory ${path} is not JSON: ${errorMessage({ error: cause })}`,
      shown: undefined,
    };
  }
  const shown = shownOf({ value: decoded });
  if (shown === undefined) {
    return { problem: `the last note's memory ${path} is not a remembered note`, shown: undefined };
  }
  return { problem: undefined, shown };
}

/**
 * After a FIRED pass, remember what a posted fleet-health card showed, or forget it when the fleet read clear.
 *
 * @param home the Slopweaver home
 * @param outcome the pass, already fired
 * @param port the register the memory is kept in
 * @returns one row saying what was remembered, a `refused` row when the register would not take the change, or none
 */
export async function recordFleetHealthShown({
  home,
  outcome,
  port,
}: {
  home: string;
  outcome: PassOutcome;
  port: FleetHealthShownPort;
}): Promise<readonly PassAction[]> {
  const reading = outcome.readings.find((one) => one.monitorId === FLEET_MONITOR);
  if (reading === undefined || reading.state === "unmeasurable" || reading.state === "steered") {
    return [];
  }
  if (reading.state === "clear") {
    const forgotten = await port.replace({ home, shown: undefined });
    if (forgotten.isErr()) {
      return [
        {
          detail: `the fleet read clear but the last note's memory did not clear: ${forgotten.error.message}`,
          kind: "refused",
          monitorId: FLEET_MONITOR,
          stepId: FLEET_MONITOR,
        },
      ];
    }
    return [];
  }
  const posted = outcome.actions.find((action) => action.monitorId === FLEET_MONITOR && action.kind === "posted");
  const shown = reading.subjects[0]?.fleet?.shown;
  if (posted === undefined || shown === undefined) {
    return [];
  }
  const remembered = await port.replace({ home, shown });
  if (remembered.isErr()) {
    return [
      {
        detail: `the note went up but its memory did not write, so the next pass may show it again: ${remembered.error.message}`,
        kind: "refused",
        monitorId: FLEET_MONITOR,
        stepId: posted.stepId,
      },
    ];
  }
  return [
    {
      detail: `remembered ${String(shown.broken.length)} failing row(s) as shown, so the next note says what changed`,
      kind: "noted",
      monitorId: FLEET_MONITOR,
      stepId: posted.stepId,
    },
  ];
}
