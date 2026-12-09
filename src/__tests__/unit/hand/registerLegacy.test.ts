import { describe, expect, it } from "vitest";

import {
  handImportSource,
  legacyHandPaths,
  legacyHandRegisterOf,
  legacyHandWitness,
  splitLines,
} from "../../../hand/registerLegacy.js";

const bytes = (text: string): Buffer => Buffer.from(text);

describe("splitLines", () => {
  it("splits on newlines, numbering from one, without the newline", () => {
    const lines = splitLines({ bytes: bytes("a\nb\n") });

    expect(lines.map((entry) => [entry.number, entry.line.toString("utf8")])).toEqual([
      [1, "a"],
      [2, "b"],
    ]);
  });

  it("keeps a cut-short last line, so a torn tail is imported as the unreadable line it is", () => {
    const lines = splitLines({ bytes: bytes("a\nb") });

    expect(lines.map((entry) => [entry.number, entry.line.toString("utf8")])).toEqual([
      [1, "a"],
      [2, "b"],
    ]);
  });

  it("keeps a blank line, numbered, so later numbers still match the old file's", () => {
    const lines = splitLines({ bytes: bytes("a\n\nc\n") });

    expect(lines.map((entry) => [entry.number, entry.line.length])).toEqual([
      [1, 1],
      [2, 0],
      [3, 1],
    ]);
  });

  it("answers nothing for no bytes", () => {
    expect(splitLines({ bytes: Buffer.alloc(0) })).toEqual([]);
  });
});

describe("legacyHandRegisterOf", () => {
  it("is absent only when neither old file is there", () => {
    expect(legacyHandRegisterOf({ register: null, sidecar: null })).toEqual({ state: "absent" });
  });

  it("is present, with no records, for an old register that is there and empty", () => {
    const legacy = legacyHandRegisterOf({ register: Buffer.alloc(0), sidecar: null });

    expect(legacy.state).toBe("present");
    expect(legacy.state === "present" ? legacy.records : "absent").toEqual([]);
  });

  it("records every nonblank register line at its number and every nonblank sidecar line at its position", () => {
    const legacy = legacyHandRegisterOf({ register: bytes("one\n\n  \ntwo\n"), sidecar: bytes("r1\n\nr3") });

    expect(
      legacy.state === "present"
        ? legacy.records.map((record) => {
            return record.kind === "line"
              ? ["line", record.lineNumber, record.line.toString("utf8")]
              : ["retirement", record.ordinal, record.body];
          })
        : "absent",
    ).toEqual([
      ["line", 1, "one"],
      ["line", 4, "two"],
      ["retirement", 1, "r1"],
      ["retirement", 3, "r3"],
    ]);
  });

  it("reads a sidecar with no register as present", () => {
    const legacy = legacyHandRegisterOf({ register: null, sidecar: bytes("r1\n") });

    expect(legacy.state).toBe("present");
  });

  it("carries the witness of both files", () => {
    const register = bytes("one\n");
    const sidecar = bytes("r1\n");
    const legacy = legacyHandRegisterOf({ register, sidecar });

    expect(legacy.state === "present" ? legacy.witness : "absent").toEqual(legacyHandWitness({ register, sidecar }));
  });
});

describe("legacyHandWitness", () => {
  it("sums both files' lengths", () => {
    expect(legacyHandWitness({ register: bytes("abc"), sidecar: bytes("de") }).bytes).toBe(5);
    expect(legacyHandWitness({ register: null, sidecar: bytes("de") }).bytes).toBe(2);
    expect(legacyHandWitness({ register: null, sidecar: null }).bytes).toBe(0);
  });

  it("is stable for the same bytes", () => {
    const first = legacyHandWitness({ register: bytes("a"), sidecar: bytes("b") });
    const second = legacyHandWitness({ register: bytes("a"), sidecar: bytes("b") });

    expect(first).toEqual(second);
    expect(first.sha256.startsWith("sha256:")).toBe(true);
  });

  it("changes when the register changes", () => {
    const base = legacyHandWitness({ register: bytes("a"), sidecar: bytes("b") });

    expect(legacyHandWitness({ register: bytes("c"), sidecar: bytes("b") }).sha256).not.toBe(base.sha256);
  });

  it("changes when the sidecar changes", () => {
    const base = legacyHandWitness({ register: bytes("a"), sidecar: bytes("b") });

    expect(legacyHandWitness({ register: bytes("a"), sidecar: bytes("c") }).sha256).not.toBe(base.sha256);
  });

  it("tells an absent file from an empty one", () => {
    const absent = legacyHandWitness({ register: null, sidecar: null });
    const empty = legacyHandWitness({ register: Buffer.alloc(0), sidecar: null });

    expect(absent.sha256).not.toBe(empty.sha256);
  });

  it("does not let bytes slide from one file into the other", () => {
    const left = legacyHandWitness({ register: bytes("ab"), sidecar: bytes("c") });
    const right = legacyHandWitness({ register: bytes("a"), sidecar: bytes("bc") });

    expect(left.sha256).not.toBe(right.sha256);
  });
});

describe("handImportSource and legacyHandPaths", () => {
  it("passes an absent old register on as absent", () => {
    expect(handImportSource({ legacy: { state: "absent" } })).toEqual({ state: "absent" });
  });

  it("passes a present one on with its records and witness", () => {
    const legacy = legacyHandRegisterOf({ register: bytes("one\n"), sidecar: null });

    expect(handImportSource({ legacy })).toEqual(legacy);
  });

  it("names the register and its sidecar side by side under the home", () => {
    const paths = legacyHandPaths({ home: "/home/x" });

    expect(paths.register).toBe("/home/x/hand-steps/steps.jsonl");
    expect(paths.sidecar).toBe("/home/x/hand-steps/unreadable-retirements.jsonl");
  });
});
