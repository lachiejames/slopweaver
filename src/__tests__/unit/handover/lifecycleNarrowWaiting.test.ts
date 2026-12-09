import { describe, expect, it } from "vitest";

import { narrowWaiting } from "../../../cli/commands/handover/startGates.js";

describe("narrowWaiting", () => {
  it("keeps only the slugs the composer does not read as done", () => {
    expect(
      narrowWaiting({
        blocker: { kind: "waiting", on: ["a", "b", "c"] },
        dependencyDone: ({ slug }) => slug === "b",
      }),
    ).toEqual({ kind: "waiting", on: ["a", "c"] });
  });

  it("answers no blocker once every waited-on slug reads done", () => {
    expect(narrowWaiting({ blocker: { kind: "waiting", on: ["a"] }, dependencyDone: () => true })).toBe(undefined);
  });

  it("passes every other blocker through untouched, even when the composer would call everything done", () => {
    expect(narrowWaiting({ blocker: { kind: "missing-dependency", on: ["a"] }, dependencyDone: () => true })).toEqual({
      kind: "missing-dependency",
      on: ["a"],
    });
  });

  it("passes no blocker through as no blocker", () => {
    expect(narrowWaiting({ blocker: undefined, dependencyDone: () => true })).toBe(undefined);
  });
});
