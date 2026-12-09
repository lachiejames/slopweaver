/**
 * Postgres `bytea`, which Drizzle has no builder for — one definition, shared by every table that keeps a line as its
 * exact bytes (`./handSteps.ts`, `./ledgerLine.ts`). postgres.js returns it as a `Buffer`.
 */
import { customType } from "drizzle-orm/pg-core";

/** A `bytea` column: written and read as a `Buffer`, so a line that is not UTF-8 survives as the bytes it was. */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});
