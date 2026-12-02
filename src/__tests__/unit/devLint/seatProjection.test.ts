import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { lintChecks } from "../../../devLint/devLint.js";
import { type SeatLintContext } from "../../../devLint/seatLint.js";
import {
  isLintProjectPath,
  LINT_PROJECT_EXCLUDED_DIRECTORIES,
  LINT_PROJECT_EXTENSIONS,
  LINT_PROJECT_ROOTS,
  prettierWholeTreeInputsChanged,
  projectSeatChecks,
  SEAT_ROOT_TYPECHECK_RESIDUE,
  seatContextLines,
  seatEmptySelectionReasons,
  seatUncovered,
} from "../../../devLint/seatProjection.js";

const BASE = "b".repeat(40);

/** The repository root, four levels above this file. */
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

const SEAT: SeatLintContext = {
  baseSha: BASE,
  changedExistingFiles: ["docs/a.md", "src/a.ts", "src/b.tsx"],
  changedOxlintFiles: ["src/a.ts", "src/b.tsx"],
  changedPaths: ["docs/a.md", "src/a.ts", "src/b.tsx", "src/gone.ts"],
  fetch: { ageMs: 90_000, source: "origin/main reflog" },
};

/** A seat whose oxlint list reaches into a nested project, so its type check is skipped. */
const SEAT_OUTSIDE: SeatLintContext = {
  ...SEAT,
  changedExistingFiles: ["desktop/src/main.ts", "src/a.ts"],
  changedOxlintFiles: ["desktop/src/main.ts", "src/a.ts"],
  changedPaths: ["desktop/src/main.ts", "src/a.ts"],
};

describe("isLintProjectPath", () => {
  it("keeps a file under each lint root, nested ones included", () => {
    expect(["src/a.ts", "eval/x/y.mts", "hooks/h.js"].map((path) => isLintProjectPath({ path }))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("refuses a file outside every root, a root-looking prefix included", () => {
    expect(
      ["desktop/src/main.ts", "site/app/page.tsx", "scripts/a.ts", "srcx/a.ts", "a.ts"].map((path) =>
        isLintProjectPath({ path }),
      ),
    ).toEqual([false, false, false, false, false]);
  });

  it("refuses a file through a dot-named or excluded directory, or itself dot-named, under a root", () => {
    expect(
      [
        "src/.cache/a.ts",
        "src/x/dist/a.ts",
        "src/node_modules/p/a.js",
        "hooks/build/a.ts",
        "eval/coverage/a.ts",
        "src/dist-cli/a.ts",
        "src/.eslintrc.cjs",
      ].map((path) => isLintProjectPath({ path })),
    ).toEqual([false, false, false, false, false, false, false]);
  });

  it("keeps a file whose NAME, not a directory, matches an excluded word", () => {
    expect(["src/build.ts", "src/dist.ts"].map((path) => isLintProjectPath({ path }))).toEqual([true, true]);
  });

  it("keeps every compiler-supported extension under a root, JavaScript ones included", () => {
    expect(
      ["a.cjs", "a.cts", "a.js", "a.jsx", "a.mjs", "a.mts", "a.ts", "a.tsx"].map((name) =>
        isLintProjectPath({ path: `src/${name}` }),
      ),
    ).toEqual([true, true, true, true, true, true, true, true]);
  });

  it("refuses a component format oxlint lints but no tsconfig here compiles, even under a root", () => {
    expect(["src/a.svelte", "src/a.vue", "hooks/a.astro"].map((path) => isLintProjectPath({ path }))).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe("the lint project contract", () => {
  // These constants restate two config files, so this pins them: a root added to `tsconfig.lint.json`, or an
  // exclude added to the root `tsconfig.json`, fails here rather than mis-deciding which files are type-checked.
  interface TsConfigShape {
    include?: string[];
    exclude?: string[];
    compilerOptions?: { allowJs?: boolean };
  }
  const read = ({ path }: { path: string }): TsConfigShape =>
    JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8")) as TsConfigShape;

  it("counts JavaScript extensions as project files only because the root tsconfig turns allowJs on", () => {
    expect(read({ path: "tsconfig.json" }).compilerOptions!.allowJs).toBe(true);
    expect([".js", ".jsx", ".mjs", ".cjs"].map((ext) => LINT_PROJECT_EXTENSIONS.has(ext))).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it("names exactly the roots the lint tsconfig includes", () => {
    const include = read({ path: "config/typescript/tsconfig.lint.json" }).include!;
    expect(include.length).toBeGreaterThan(0);
    expect(include.map((glob) => glob.replace("../../", "").replace("**/*", ""))).toEqual(LINT_PROJECT_ROOTS);
  });

  it("names exactly the any-depth directory excludes the root tsconfig carries", () => {
    const exclude = read({ path: "tsconfig.json" }).exclude!;
    expect(exclude.length).toBeGreaterThan(0);
    const anyDepth = exclude.filter((glob) => glob.startsWith("**/") && glob !== "**/.*").map((glob) => glob.slice(3));
    expect(anyDepth).toEqual([...LINT_PROJECT_EXCLUDED_DIRECTORIES]);
    expect(exclude.includes("**/.*")).toBe(true);
  });
});

describe("prettierWholeTreeInputsChanged", () => {
  it("returns each formatter input the branch changed, a deleted one included, in path order", () => {
    expect(
      prettierWholeTreeInputsChanged({
        changedPaths: ["yarn.lock", "src/a.ts", ".prettierignore", "package.json", ".prettierrc"],
      }),
    ).toEqual([".prettierignore", ".prettierrc", "package.json", "yarn.lock"]);
  });

  it("ignores a nested manifest and a lookalike name", () => {
    expect(
      prettierWholeTreeInputsChanged({ changedPaths: ["site/package.json", "desktop/yarn.lock", ".prettierrc.bak"] }),
    ).toEqual([]);
  });
});

// `isSeatCheck`, and the cases `projectSeatChecks`, `seatUncovered` and `seatContextLines` had before the lane
// narrowed prettier, stay in `seatLint.test.ts` where they began; this file holds the cases that are new.
describe("projectSeatChecks", () => {
  it("projects the REAL prettier row onto every changed file that still exists, never `.`", () => {
    const real = lintChecks({ cwd: "/repo" }).find((check) => check.name === "prettier")!;
    expect(projectSeatChecks({ checks: [real], seat: SEAT })).toEqual([
      {
        args: [
          "--experimental-cli",
          "--no-cache",
          "--parallel-workers",
          "4",
          "--check",
          "--ignore-unknown",
          "--no-error-on-unmatched-pattern",
          "--",
          "docs/a.md",
          "src/a.ts",
          "src/b.tsx",
        ],
        cmd: real.cmd,
        env: { SLOPWEAVER_COVERAGE_BASE_SHA: BASE },
        name: "prettier",
      },
    ]);
  });

  it("drops prettier when no changed file still exists, since a bare run walks the tree", () => {
    const real = lintChecks({ cwd: "/repo" }).find((check) => check.name === "prettier")!;
    expect(projectSeatChecks({ checks: [real], seat: { ...SEAT, changedExistingFiles: [] } })).toEqual([]);
  });

  it("runs the REAL oxlint row without --type-check when one file is outside the lint project", () => {
    const real = lintChecks({ cwd: "/repo" }).find((check) => check.name === "oxlint")!;
    expect(projectSeatChecks({ checks: [real], seat: SEAT_OUTSIDE })[0]!.args).toEqual([
      "--type-aware",
      "--tsconfig",
      "./config/typescript/tsconfig.lint.json",
      "--deny-warnings",
      "--no-error-on-unmatched-pattern",
      "--",
      "desktop/src/main.ts",
      "src/a.ts",
    ]);
  });
});

describe("seatEmptySelectionReasons", () => {
  it("says why each narrowed gate was dropped, oxlint first", () => {
    expect(seatEmptySelectionReasons({ skipped: ["prettier", "oxlint"] })).toEqual([
      "the seat lane narrows oxlint to the changed files, and this branch changed none oxlint lints",
      "the seat lane narrows prettier to the changed files that still exist, and this branch has none",
    ]);
  });

  it("adds nothing for a gate the lane leaves out by rule rather than by an empty file list", () => {
    expect(seatEmptySelectionReasons({ skipped: ["knip"] })).toEqual([]);
  });
});

describe("seatUncovered", () => {
  it("owes whole-tree prettier when a formatter input changed, and names the skipped type check", () => {
    const seat = { ...SEAT_OUTSIDE, changedPaths: [...SEAT_OUTSIDE.changedPaths, "yarn.lock", ".prettierrc"] };
    expect(seatUncovered({ checks: [], seat })).toEqual([
      "whole-tree prettier (formatter inputs changed: .prettierrc, yarn.lock)",
      "changed-file oxlint --type-check (skipped because 1 file(s) are outside the lint project; " +
        "`slopweaver dev targeted-tests` typechecks a site/ or desktop/src/ change)",
      "whole-tree oxlint",
      SEAT_ROOT_TYPECHECK_RESIDUE,
    ]);
  });

  it("skips and names the type check for a component file under a lint root, which no tsconfig compiles", () => {
    const seat = { ...SEAT, changedExistingFiles: ["src/a.svelte"], changedOxlintFiles: ["src/a.svelte"] };
    const real = lintChecks({ cwd: "/repo" }).find((check) => check.name === "oxlint")!;
    expect(projectSeatChecks({ checks: [real], seat })[0]!.args.includes("--type-check")).toBe(false);
    expect(seatUncovered({ checks: [], seat })[0]).toBe(
      "changed-file oxlint --type-check (skipped because 1 file(s) are outside the lint project; " +
        "`slopweaver dev targeted-tests` typechecks a site/ or desktop/src/ change)",
    );
  });
});

describe("seatContextLines", () => {
  it("says why oxlint skips its type check when a file is outside the lint project", () => {
    expect(seatContextLines({ seat: SEAT_OUTSIDE })[2]).toBe(
      "changed-file oxlint: 2 eligible file(s) — --type-check skipped because 1 file(s) are outside the lint project",
    );
  });
});
