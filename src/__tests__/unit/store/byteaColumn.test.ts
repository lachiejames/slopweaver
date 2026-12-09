/*
 * The shared `bytea` column type (`src/store/schema/bytea.ts`): the one definition every table that keeps a line as its
 * exact bytes declares its column with.
 */
import { pgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { bytea } from "../../../store/schema/bytea.js";
import { handStepEventTable } from "../../../store/schema/handSteps.js";
import { ledgerLineTable } from "../../../store/schema/ledgerLine.js";

describe("bytea", () => {
  it("declares a Postgres bytea column", () => {
    const table = pgTable("probe", { line: bytea("line").notNull() });
    expect(table.line.getSQLType()).toBe("bytea");
  });

  it("is the type of both tables that keep a line as bytes", () => {
    expect([handStepEventTable.line.getSQLType(), ledgerLineTable.line.getSQLType()]).toEqual(["bytea", "bytea"]);
  });
});
