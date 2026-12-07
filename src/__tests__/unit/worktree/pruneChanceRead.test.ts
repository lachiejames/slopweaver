/**
 * `src/worktree/pruneChanceRead.ts` over a real throwaway home: the tail read, the rotated predecessor in front of
 * a short live log, and the reading of a home that never launched a prune.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PRUNE_CHANCE_TAIL_BYTES, readPruneChance, tailLines } from "../../../worktree/pruneChanceRead.js";

const T1 = "2026-12-07T02:11:14.109Z cause=threshold free=64.4GB launching: worktree prune --apply --if-idle";
const PASS = 'prune-progress {"candidates":68,"owedAfter":56,"removed":12,"scanComplete":true}';
const T2 = "2026-12-07T02:33:57.428Z cause=threshold free=65.4GB launching: worktree prune --apply --if-idle";

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "prune-chance-"));
  mkdirSync(join(home, "worktree-bundles"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

const logPath = (): string => join(home, "worktree-bundles", "auto-prune.log");

describe("readPruneChance", () => {
  it("reads a home that never launched a prune as not witnessed", () => {
    expect(readPruneChance({ home })).toStrictEqual({ gap: "no-threshold-launch", kind: "not-witnessed" });
  });

  it("joins the rotated log in front of a short live one", () => {
    writeFileSync(`${logPath()}.1`, `older prose\n${T1}\n${PASS}\n`);
    writeFileSync(logPath(), `${T2}\n`);

    expect(readPruneChance({ home })).toMatchObject({ kind: "had-chance", witness: { spanSeconds: 1363 } });
  });

  it("reads only the tail of a live log longer than the bound, dropping the line the cut began inside", () => {
    const filler = `${"x".repeat(199)}\n`.repeat(Math.ceil(PRUNE_CHANCE_TAIL_BYTES / 200) + 10);
    // The malformed progress line sits before the window, so reading the whole file would have refused.
    writeFileSync(`${logPath()}.1`, `${T1}\n${PASS}\n`);
    writeFileSync(logPath(), `prune-progress {not json\n${filler}${T2}\n`);

    expect(readPruneChance({ home })).toStrictEqual({ gap: "no-complete-pass", kind: "not-witnessed" });
  });

  it("reads an unreadable log as unreadable, never as relieved", () => {
    writeFileSync(logPath(), `${T1}\n${PASS}\n${T2}\n`);
    chmodSync(logPath(), 0o200);

    const reading = readPruneChance({ home });

    chmodSync(logPath(), 0o600);
    expect(reading.kind).toBe("unreadable");
  });
});

describe("tailLines", () => {
  it("drops the first line only when the cut began inside it", () => {
    expect(tailLines({ newer: { cut: true, text: "tail of a line\nwhole\n" }, older: undefined })).toStrictEqual([
      "whole",
    ]);
    expect(tailLines({ newer: { cut: false, text: "first\nsecond\n" }, older: undefined })).toStrictEqual([
      "first",
      "second",
    ]);
  });

  it("ends an older tail's unterminated last line before the newer file starts", () => {
    expect(tailLines({ newer: { cut: false, text: "b\n" }, older: { cut: false, text: "a" } })).toStrictEqual([
      "a",
      "b",
    ]);
  });
});
