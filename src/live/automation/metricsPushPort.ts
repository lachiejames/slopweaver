/**
 * The exact payload each `metrics-push` firing sent — the `recipe-metrics-push` register of `keyed_register`, one row
 * per recipe and UTC day keyed `<recipeId>/<utcDay>`.
 *
 * The payload itself travels between the two legs as a RUNTIME handoff file (`./metricsPush.ts` says why it is a
 * file); this row is what keeps "what did that run submit" answerable after the runtime directory is gone. A row
 * holds the payload document verbatim — the door reads whatever `datadog produce` wrote, so nothing here narrows
 * it. A re-run of a day replaces its row by one compare-and-set, never retried; a store outage refuses, and the
 * retired `live/recipe/metrics-push/` directory is imported once (`./slotAttemptHomeImport.ts`) and never read again.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  type KeyedRegisterOperations,
  type KeyedRegisterSeams,
  keyedRegister,
  productionKeyedRegisterSeams,
} from "../../store/keyedRegister.js";
import type { RecipeError } from "./errors.js";
import { LEGACY_UNPARSEABLE_FIELD, readMetricsPushImport } from "./slotAttemptHomeImport.js";
import { recipeStoreErrors } from "./storeErrors.js";

/** The metrics-push register's one door. */
export interface MetricsPushRecordPort {
  /** Record the payload one firing sent for one UTC day: create its row, or replace it by compare-and-set. */
  readonly record: (request: {
    readonly home: string;
    readonly recipeId: string;
    readonly utcDay: string;
    readonly payload: unknown;
  }) => Promise<Result<void, RecipeError>>;
  /** The payload recorded for one recipe and UTC day, `undefined` when none was. */
  readonly read: (request: {
    readonly home: string;
    readonly recipeId: string;
    readonly utcDay: string;
  }) => Promise<Result<unknown, RecipeError>>;
}

/** The register operations the port is written over. */
export type MetricsPushRegister = KeyedRegisterOperations<unknown, RecipeError>;

const METRICS_PUSH_ERRORS = recipeStoreErrors({ register: "metrics-push" });

/**
 * The key one recipe's payload for one UTC day lives under.
 *
 * @param recipeId the row
 * @param utcDay the `YYYY-MM-DD` the firing covered
 * @returns `<recipeId>/<utcDay>`
 */
export function metricsPushKey({ recipeId, utcDay }: { recipeId: string; utcDay: string }): string {
  return `${recipeId}/${utcDay}`;
}

/**
 * Decode one stored payload: any JSON document, bar the stand-in a retired file that was not JSON imported as.
 *
 * @param key the row's key
 * @param value the stored document
 * @returns the payload, or `METRICS_PUSH_INVALID`
 */
export function decodeStoredMetricsPayload({ key, value }: { key: string; value: unknown }): Result<unknown, RecipeError> {
  if (typeof value === "object" && value !== null && LEGACY_UNPARSEABLE_FIELD in value) {
    return err(METRICS_PUSH_ERRORS.invalid({ detail: "the retired payload file was not JSON", key }));
  }
  return ok(value);
}

/**
 * The register seams every port shares bar the connection: the one-time import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function metricsPushDomainSeams(): Omit<KeyedRegisterSeams<unknown, RecipeError>, "connect"> {
  return {
    decodeStored: decodeStoredMetricsPayload,
    errors: METRICS_PUSH_ERRORS,
    readImport: ({ home }) =>
      readMetricsPushImport({ home }).mapErr((problem) => METRICS_PUSH_ERRORS.importUnreadable(problem)),
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's operations
 * @returns the port
 */
export function metricsPushRecordPortOver({ register }: { register: MetricsPushRegister }): MetricsPushRecordPort {
  return {
    read: async ({ home, recipeId, utcDay }) => {
      const read = await register.get({ home, key: metricsPushKey({ recipeId, utcDay }) });
      return read.map((stored) => stored?.document);
    },
    record: async ({ home, recipeId, utcDay, payload }) => {
      const key = metricsPushKey({ recipeId, utcDay });
      const current = await register.get({ home, key });
      if (current.isErr()) {
        return err(current.error);
      }
      const written =
        current.value === undefined
          ? await register.insertIfAbsent({ document: payload, home, key })
          : await register.compareAndSet({ document: payload, expectedRevision: current.value.revision, home, key });
      return written.map(() => undefined);
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port the `metrics-push` executor is handed through `recipeStorePorts()`
 */
export function metricsPushRecordPort(): MetricsPushRecordPort {
  return metricsPushRecordPortOver({
    register: keyedRegister({
      seams: productionKeyedRegisterSeams({ ...metricsPushDomainSeams(), register: "recipe-metrics-push" }),
    }),
  });
}
