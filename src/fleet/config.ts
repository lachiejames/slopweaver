/**
 * The fleet's one setting: an owner-chosen count of seats, the denominator of the sessions page's capacity line.
 *
 * There is no default. How many sessions a machine holds is a property of that machine and that owner, and a number
 * written here for one of them would read as the truth on every other install — which it did, as 15, the work
 * machine's fleet. So an install nobody configured has NO configured capacity: the page counts what is online and
 * draws no empty slots, and the readings that are actually measured — `machine capacity` for what the machine admits
 * now, `fleet ceiling` for what the plans carry — answer "how many more". A file or row that is present and malformed
 * is an ERROR rather than the unconfigured state: a capacity line quietly dropping its denominator over a setting
 * that says something else would misreport the one number the page leads with.
 *
 * Pure.
 */
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import { type FleetConfigInvalidError, FleetErrors } from "./errors.js";

/** The configured fleet: a capacity the owner set with `fleet configure --capacity`. */
export interface FleetConfig {
  readonly schemaVersion: 1;
  readonly capacity: number;
}

/** The largest capacity a configuration may name — far past one machine, so only a typo hits it. */
export const MAX_FLEET_CAPACITY = 100;

/**
 * Whether a number is a capacity the page can render.
 *
 * @param value the candidate
 * @returns true for a whole number from 1 to {@link MAX_FLEET_CAPACITY}
 */
export function isFleetCapacity({ value }: { value: number }): boolean {
  return Number.isInteger(value) && value >= 1 && value <= MAX_FLEET_CAPACITY;
}

/**
 * Read a configuration value that is present — a stored row, or the legacy file's decoded JSON.
 *
 * @param value the decoded value
 * @param path where it was read from, for the error
 * @returns the configuration, or why it is unusable
 */
export function parseFleetConfig({
  value,
  path,
}: {
  value: unknown;
  path: string;
}): Result<FleetConfig, FleetConfigInvalidError> {
  if (!isRecord(value)) {
    return err(FleetErrors.configInvalid({ path, why: "not an object" }));
  }
  const record = value;
  if (record["schemaVersion"] !== 1) {
    return err(FleetErrors.configInvalid({ path, why: "schemaVersion is not 1" }));
  }
  const capacity = record["capacity"];
  if (typeof capacity !== "number" || !isFleetCapacity({ value: capacity })) {
    return err(
      FleetErrors.configInvalid({
        path,
        why: `capacity must be a whole number from 1 to ${String(MAX_FLEET_CAPACITY)}`,
      }),
    );
  }
  return ok({ capacity, schemaVersion: 1 });
}
