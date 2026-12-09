/**
 * The unreadable sentinel the legacy Codex import leaves for a finished pass whose record will not project
 * (`src/store/fleet/codexPassSentinel.ts`): the row it builds and the id a non-uuid directory is stored under.
 */
import { describe, expect, it } from "vitest";

import { isStoredPassIdShape } from "../../../../codex/ledgerStore.js";
import {
  derivedPassId,
  UNPROJECTABLE_PASS_OUTCOME,
  unprojectablePassRow,
} from "../../../../store/fleet/codexPassSentinel.js";

describe("unprojectablePassRow", () => {
  it("marks the row with the sentinel outcome, names the home that may clear it, and keeps both files' exact bytes", () => {
    const recordBytes = Buffer.from("{ not json", "utf8");
    const artifactBytes = Buffer.from("# published\n", "utf8");
    const createdAt = new Date("2026-12-09T01:00:00.000Z");

    const row = unprojectablePassRow({
      artifactBytes,
      createdAt,
      home: "/h/importer",
      id: "00000000-0000-4000-8000-0000000000e7",
      reason: "record.json line 1 is not JSON",
      recordBytes,
    });

    expect(row).toEqual({
      artifact: null,
      artifactBytes,
      createdAt,
      id: "00000000-0000-4000-8000-0000000000e7",
      outcome: "unprojectable",
      record: { home: "/h/importer", unprojectable: "record.json line 1 is not JSON" },
      recordBytes,
    });
    expect(UNPROJECTABLE_PASS_OUTCOME).toBe("unprojectable");
  });
});

describe("derivedPassId", () => {
  it("maps one directory name to one uuid-shaped id, every time", () => {
    const first = derivedPassId({ name: "not-a-uuid" });

    expect(first).toBe(derivedPassId({ name: "not-a-uuid" }));
    expect(isStoredPassIdShape({ artifactId: first })).toBe(true);
  });

  it("maps two names to two ids, so two stray directories never share a row", () => {
    expect(derivedPassId({ name: "stray-a" })).not.toBe(derivedPassId({ name: "stray-b" }));
  });
});
