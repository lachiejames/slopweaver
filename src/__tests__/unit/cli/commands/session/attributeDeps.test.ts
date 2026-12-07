/**
 * `session attribute`'s production reads over a throwaway state home: a reaped review snapshot reads as gone (not a
 * failed read), one whose directory holds no record yet names no preparer, and a home with no receipts, ledger or
 * pass records reads as empty rather than failing.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap } from "#lib/result.js";

import { productionSessionAttributeDeps } from "../../../../../cli/commands/session/attributeDeps.js";
import { preparationsDirectory } from "../../../../../outbound/github/descriptionReviewStore.js";
import { stateHomePaths } from "../../../../../stateHome.js";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "attribute-deps-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

describe("productionSessionAttributeDeps", () => {
  it("reads a reaped snapshot as gone, and an empty one as naming no preparer", () => {
    const deps = productionSessionAttributeDeps();
    expect(unwrap(deps.readPreparer({ home, preparationId: "prep-reaped" }))).toBeUndefined();
    mkdirSync(join(preparationsDirectory({ home }), "prep-empty"), { recursive: true });
    expect(unwrap(deps.readPreparer({ home, preparationId: "prep-empty" }))).toEqual({
      unplaced: "its review snapshot names no session that prepared it",
    });
  });

  it("reads a home holding no receipts, session ledger or pass records as empty", () => {
    const deps = productionSessionAttributeDeps();
    expect([...unwrap(deps.readReceiptPreparers({ home })).entries()]).toEqual([]);
    expect(unwrap(deps.readLedger({ home }))).toBe("");
    expect(unwrap(deps.readPasses({ orchestrationRoot: stateHomePaths({ home }).orchestration }))).toEqual({
      records: [],
      unreadable: 0,
      withoutSidecar: 0,
    });
  });
});
