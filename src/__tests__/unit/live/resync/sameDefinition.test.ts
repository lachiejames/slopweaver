import { describe, expect, it } from "vitest";

import type { RecipeDefinition } from "../../../../live/automation/definition.js";
import { canonicalJson, sameDefinition, unplacedShape } from "../../../../live/resync/sameDefinition.js";

/** A resync row as a pass derives it. */
const ROW: RecipeDefinition = {
  cadence: "0 3 * * *",
  destination: { kind: "local-atlas" },
  effect: "read-write",
  enabled: true,
  kind: "verb-run",
  onMissed: "skip",
  params: { argv: ["automation", "resync", "acme"] },
  recipeId: "resync-atlas-acme",
  schemaVersion: 1,
  workspace: "self",
};

describe("canonicalJson", () => {
  it("prints two objects with their keys in different orders alike", () => {
    expect(canonicalJson({ value: { b: 1, a: { d: 2, c: 3 } } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it("drops a key holding undefined, which a written file does not have", () => {
    expect(canonicalJson({ value: { a: 1, hold: undefined } })).toBe('{"a":1}');
  });

  it("keeps a null, which a file does hold", () => {
    expect(canonicalJson({ value: { a: null } })).toBe('{"a":null}');
  });
});

describe("sameDefinition", () => {
  it("matches a row read back with its unset optional keys as undefined", () => {
    expect(sameDefinition({ left: { ...ROW, hold: undefined, names: undefined }, right: ROW })).toBe(true);
  });

  it("refuses a row differing only in enabled", () => {
    expect(sameDefinition({ left: { ...ROW, enabled: false }, right: ROW })).toBe(false);
  });

  it("refuses a row carrying an extra params field", () => {
    expect(sameDefinition({ left: { ...ROW, params: { ...ROW.params, extra: true } }, right: ROW })).toBe(false);
  });
});

describe("unplacedShape", () => {
  it("removes the workspace key itself, not only its value", () => {
    expect(Object.keys(unplacedShape({ definition: ROW }))).not.toContain("workspace");
    expect(unplacedShape({ definition: ROW }).recipeId).toBe("resync-atlas-acme");
  });
});
