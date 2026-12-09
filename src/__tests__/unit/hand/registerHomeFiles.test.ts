import { describe, expect, it } from "vitest";

import {
  type HomeFileHandRegister,
  handHomeFilePaths,
  handHomeFileWitness,
  handImportSource,
  homeFileHandRegisterOf,
  splitLines,
} from "../../../hand/registerHomeFiles.js";

describe("splitLines", () => {
  it("splits on newlines, numbering from one, without the newline", () => {
    const lines = splitLines({ bytes: Buffer.from("a\nb\n") });

    expect(lines.map((entry) => [entry.number, entry.line.toString("utf8")])).toEqual([
      [1, "a"],
      [2, "b"],
    ]);
  });

  it("keeps a cut-short last line, so a torn tail is imported as the unreadable line it is", () => {
    const lines = splitLines({ bytes: Buffer.from("a\nb") });

    expect(lines.map((entry) => [entry.number, entry.line.toString("utf8")])).toEqual([
      [1, "a"],
      [2, "b"],
    ]);
  });

  it("keeps a blank line, numbered, so later numbers still match the old file's", () => {
    const lines = splitLines({ bytes: Buffer.from("a\n\nc\n") });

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

/** One well-formed retirement line, as `hand line-retire` writes it, for the line it names. */
function retirementLine({ lineNumber }: { lineNumber: number }): string {
  return JSON.stringify({
    bySession: null,
    kind: "unreadable-line-retired",
    lineNumber,
    lineSha256: "a".repeat(64),
    reason: "settled by a later line",
    retiredIso: "2026-12-09T00:00:00.000Z",
    settledByLine: lineNumber + 1,
    settledByLineSha256: "b".repeat(64),
    sourceSha256: "c".repeat(64),
    stepId: "gcloud-signin",
  });
}

/** The present arm of a read, or a thrown failure naming the absent one. */
function present({
  homeFiles,
}: {
  homeFiles: HomeFileHandRegister;
}): Extract<HomeFileHandRegister, { state: "present" }> {
  if (homeFiles.state !== "present") {
    throw new Error("expected the old files to read as present");
  }
  return homeFiles;
}

/** Each record as a plain tuple, so one assertion compares them all. */
function recordTuples({ homeFiles }: { homeFiles: HomeFileHandRegister }): readonly (readonly (number | string)[])[] {
  return present({ homeFiles }).records.map((record) =>
    record.kind === "line"
      ? ["line", record.lineNumber, record.line.toString("utf8")]
      : ["retirement", record.ordinal, record.body],
  );
}

describe("homeFileHandRegisterOf", () => {
  it("is absent only when neither old file is there", () => {
    expect(homeFileHandRegisterOf({ register: null, sidecar: null })).toEqual({ state: "absent" });
  });

  it("is present, with no records, for an old register that is there and empty", () => {
    expect(
      present({ homeFiles: homeFileHandRegisterOf({ register: Buffer.alloc(0), sidecar: null }) }).records,
    ).toEqual([]);
  });

  it("records every nonblank register line at its number and every well-formed retirement at its position", () => {
    const sidecar = Buffer.from(`${retirementLine({ lineNumber: 1 })}\n\n${retirementLine({ lineNumber: 4 })}`);
    const homeFiles = homeFileHandRegisterOf({ register: Buffer.from("one\n\n  \ntwo\n"), sidecar });

    expect(recordTuples({ homeFiles })).toEqual([
      ["line", 1, "one"],
      ["line", 4, "two"],
      ["retirement", 1, retirementLine({ lineNumber: 1 })],
      ["retirement", 3, retirementLine({ lineNumber: 4 })],
    ]);
  });

  it("imports no sidecar line the file reader never honoured, a NUL the store cannot hold among them", () => {
    const sidecar = Buffer.concat([
      Buffer.from("not a retirement\n"),
      Buffer.from([0x00, 0x0a]),
      Buffer.from(retirementLine({ lineNumber: 2 })),
    ]);
    const homeFiles = homeFileHandRegisterOf({ register: null, sidecar });

    expect(recordTuples({ homeFiles })).toEqual([["retirement", 3, retirementLine({ lineNumber: 2 })]]);
  });

  it("reads a sidecar with no register as present", () => {
    expect(homeFileHandRegisterOf({ register: null, sidecar: Buffer.from("r1\n") }).state).toBe("present");
  });

  it("carries the witness of both files", () => {
    const register = Buffer.from("one\n");
    const sidecar = Buffer.from("r1\n");

    expect(present({ homeFiles: homeFileHandRegisterOf({ register, sidecar }) }).witness).toEqual(
      handHomeFileWitness({ register, sidecar }),
    );
  });
});

describe("handHomeFileWitness", () => {
  it("sums both files' lengths", () => {
    expect(handHomeFileWitness({ register: Buffer.from("abc"), sidecar: Buffer.from("de") }).bytes).toBe(5);
    expect(handHomeFileWitness({ register: null, sidecar: Buffer.from("de") }).bytes).toBe(2);
    expect(handHomeFileWitness({ register: null, sidecar: null }).bytes).toBe(0);
  });

  it("is stable for the same bytes", () => {
    const first = handHomeFileWitness({ register: Buffer.from("a"), sidecar: Buffer.from("b") });
    const second = handHomeFileWitness({ register: Buffer.from("a"), sidecar: Buffer.from("b") });

    expect(first).toEqual(second);
    expect(first.sha256.startsWith("sha256:")).toBe(true);
  });

  it("changes when the register changes", () => {
    const base = handHomeFileWitness({ register: Buffer.from("a"), sidecar: Buffer.from("b") });

    expect(handHomeFileWitness({ register: Buffer.from("c"), sidecar: Buffer.from("b") }).sha256).not.toBe(base.sha256);
  });

  it("changes when the sidecar changes", () => {
    const base = handHomeFileWitness({ register: Buffer.from("a"), sidecar: Buffer.from("b") });

    expect(handHomeFileWitness({ register: Buffer.from("a"), sidecar: Buffer.from("c") }).sha256).not.toBe(base.sha256);
  });

  it("tells an absent file from an empty one", () => {
    const absent = handHomeFileWitness({ register: null, sidecar: null });
    const empty = handHomeFileWitness({ register: Buffer.alloc(0), sidecar: null });

    expect(absent.sha256).not.toBe(empty.sha256);
  });

  it("does not let bytes slide from one file into the other", () => {
    const left = handHomeFileWitness({ register: Buffer.from("ab"), sidecar: Buffer.from("c") });
    const right = handHomeFileWitness({ register: Buffer.from("a"), sidecar: Buffer.from("bc") });

    expect(left.sha256).not.toBe(right.sha256);
  });
});

describe("handImportSource and handHomeFilePaths", () => {
  it("passes an absent old register on as absent", () => {
    expect(handImportSource({ homeFiles: { state: "absent" } })).toEqual({ state: "absent" });
  });

  it("passes a present one on with its records and witness", () => {
    const homeFiles = homeFileHandRegisterOf({ register: Buffer.from("one\n"), sidecar: null });

    expect(handImportSource({ homeFiles })).toEqual(homeFiles);
  });

  it("names the register and its sidecar side by side under the home", () => {
    const paths = handHomeFilePaths({ home: "/home/x" });

    expect(paths.register).toBe("/home/x/hand-steps/steps.jsonl");
    expect(paths.sidecar).toBe("/home/x/hand-steps/unreadable-retirements.jsonl");
  });
});
