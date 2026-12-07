/**
 * The sessions page's capacity: how many sessions are online, over the count the owner configured — or over nothing,
 * when nobody configured one. How many sessions a machine holds is that machine's and that owner's, so there is no
 * default: an unconfigured install reads `12 online`, and a denominator no owner chose never reads as a measurement.
 */
import { isRecord } from "./desktopBridge";

/** Sessions online, over the owner's configured count — `null` when no capacity was configured. */
export interface FleetCapacity {
  readonly online: number;
  readonly configured: number | null;
}

/** A whole, non-negative count, or `undefined` when it is not one. */
function countOf({ value }: { value: unknown }): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/**
 * The `fleet health --json` document's `capacity` field.
 *
 * @param value the document's `capacity`, unvalidated
 * @returns the capacity, or undefined when either half is malformed
 */
export function parseFleetCapacity({ value }: { value: unknown }): FleetCapacity | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const online = countOf({ value: value["online"] });
  if (online === undefined) {
    return undefined;
  }
  if (value["configured"] === null) {
    return { configured: null, online };
  }
  const configured = countOf({ value: value["configured"] });
  if (configured === undefined) {
    return undefined;
  }
  return { configured, online };
}

/**
 * The capacity line's count: online over the configured capacity, or online alone when nobody configured one.
 *
 * @param capacity the health's capacity
 * @returns e.g. `12 of 15 online`, or `12 online`
 */
export function fleetCapacityText({ capacity }: { capacity: FleetCapacity }): string {
  if (capacity.configured === null) {
    return `${String(capacity.online)} online`;
  }
  return `${String(capacity.online)} of ${String(capacity.configured)} online`;
}
