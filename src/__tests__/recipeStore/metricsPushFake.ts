/**
 * The metrics-push register over an in-memory store, for unit tests: the REAL port and register orchestration with
 * the real retired-file import and decoder, the database alone swapped (`../keyedRegisterFake.ts`).
 */
import type { RecipeError } from "../../live/automation/errors.js";
import {
  type MetricsPushRecordPort,
  metricsPushDomainSeams,
  metricsPushRecordPortOver,
} from "../../live/automation/metricsPushPort.js";
import { type InMemoryKeyedRegister, inMemoryKeyedRegister } from "../keyedRegisterFake.js";

/** The instant every fake row is stamped with. */
const FAKE_NOW = new Date("2026-09-08T00:00:00.000Z");

/**
 * The register under the port, so a test can count writes or make the next operation fail.
 *
 * @returns a fresh, empty in-memory register
 */
export function memoryMetricsPushRegister(): InMemoryKeyedRegister<unknown, RecipeError> {
  return inMemoryKeyedRegister({ ...metricsPushDomainSeams(), now: () => FAKE_NOW, seed: [] });
}

/**
 * The port over an in-memory store.
 *
 * @param register the register to run over, when a test keeps hold of it; a fresh empty one otherwise
 * @returns the port
 */
export function memoryMetricsPushRecordPort({
  register = memoryMetricsPushRegister(),
}: {
  register?: InMemoryKeyedRegister<unknown, RecipeError>;
} = {}): MetricsPushRecordPort {
  return metricsPushRecordPortOver({ register });
}
