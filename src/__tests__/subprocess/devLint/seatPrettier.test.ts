/**
 * The seat lane's changed-file Prettier in a real process: the exact argv `projectSeatChecks` builds from the REAL
 * registry row, run with the installed binary against the committed `.prettierrc` in a throwaway directory. It
 * passes over a formatted file plus everything the lane hands it that Prettier must leave alone — a path
 * `.prettierignore` names, a binary, a type Prettier has no parser for, and a path that vanished before the spawn
 * — and fails on an unformatted file. That is what makes handing it every changed path safe: the unit tests pin
 * the argv, and only a real Prettier can say what the argv does.
 *
 * Subprocess, not unit: the subject is an installed binary and the files it reads (`.claude/rules/testing.md`).
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lintChecks } from "../../../devLint/devLint.js";
import { type SeatLintContext } from "../../../devLint/seatLint.js";
import { projectSeatChecks } from "../../../devLint/seatProjection.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** A deadline rather than a request: a hung formatter fails loudly instead of hanging the lane. */
const RUN_DEADLINE_MS = 60_000;

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "seat-prettier-"));
  copyFileSync(join(repoRoot, ".prettierrc"), join(dir, ".prettierrc"));
  writeFileSync(join(dir, ".prettierignore"), "ignored.md\n");
  writeFileSync(join(dir, "ok.ts"), "export const a = 1;\n");
  writeFileSync(join(dir, "bad.ts"), "export   const a=1\n");
  writeFileSync(join(dir, "ignored.md"), "#   not   formatted\n\n\n\n");
  writeFileSync(join(dir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]));
  writeFileSync(join(dir, "run.sh"), "echo   hi\n");
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

/**
 * Run the seat lane's projected prettier row over `files` inside the throwaway directory.
 *
 * @param files the paths the lane would hand Prettier
 * @returns the exit status and combined output
 */
const runSeatPrettier = ({ files }: { files: readonly string[] }): { status: number | null; output: string } => {
  const real = lintChecks({ cwd: repoRoot }).find((check) => check.name === "prettier")!;
  const seat: SeatLintContext = {
    baseSha: "a".repeat(40),
    changedExistingFiles: files,
    changedOxlintFiles: [],
    changedPaths: files,
    fetch: { ageMs: 0, source: "FETCH_HEAD" },
  };
  const projected = projectSeatChecks({ checks: [real], seat })[0]!;
  const run = spawnSync(projected.cmd, projected.args, { cwd: dir, encoding: "utf8", timeout: RUN_DEADLINE_MS });
  return { output: `${run.stdout}${run.stderr}`, status: run.status };
};

describe("seat changed-file prettier", () => {
  it("passes a formatted file beside an ignored path, a binary, an unknown type and a vanished path", () => {
    const run = runSeatPrettier({ files: ["ignored.md", "logo.png", "missing.ts", "ok.ts", "run.sh"] });
    expect(run.status).toBe(0);
  });

  it("fails on the ignored file once `.prettierignore` stops naming it — the control that makes the pass mean something", () => {
    writeFileSync(join(dir, ".prettierignore"), "");
    const run = runSeatPrettier({ files: ["ignored.md", "ok.ts"] });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("ignored.md");
  });

  it("fails on an unformatted file and names it", () => {
    const run = runSeatPrettier({ files: ["bad.ts", "ok.ts"] });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("bad.ts");
  });
});
