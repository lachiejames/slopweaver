/**
 * How the seat lane turns the one registry into the gates it spawns, and what it says it left out — the pure
 * half of the lane, beside `seatLint.ts`, which resolves the base and the changed paths these decisions read.
 *
 * **A projection over the one registry, never a second list.** `lintChecks` stays the registry every proof reads;
 * {@link isSeatCheck} filters it and {@link projectSeatChecks} rewrites the two rows whose seat form differs —
 * `oxlint` and `prettier`, each narrowed from the whole tree to the files this branch changed, oxlint
 * type-checking them too when all sit in the lint project. What the lane leaves out it NAMES on every run
 * ({@link seatUncovered}), because a green from a narrower bar reads as the whole bar otherwise — and the one
 * gap no narrowing closes, an untouched caller broken by a changed signature, stays the root typecheck's.
 */
import { extname } from "node:path";

import { WHOLE_TREE_GATES } from "../admit/devLintInvocation.js";
import { type LintCheck } from "./devLint.js";
import { FLOOR_BASE_ENV } from "./gitAtCommit.js";
import { ageLabel, type SeatLintContext } from "./seatLint.js";

/**
 * The directories `config/typescript/tsconfig.lint.json` includes, each with its trailing slash — the project
 * the seat's changed-file oxlint type-checks against. A unit test ties this list to that file's `include`.
 */
export const LINT_PROJECT_ROOTS: readonly string[] = ["src/", "eval/", "hooks/"];

/**
 * The directory names the root `tsconfig.json` excludes at any depth (`**\/build` and the rest), which the lint
 * tsconfig inherits. A path through one is outside the project even under a {@link LINT_PROJECT_ROOTS} root. A
 * unit test ties this list to that file's `exclude`.
 */
export const LINT_PROJECT_EXCLUDED_DIRECTORIES: ReadonlySet<string> = new Set([
  "build",
  "coverage",
  "dist",
  "dist-cli",
  "node_modules",
]);

/**
 * The extensions a `**\/*` include takes into a TypeScript project with `allowJs` on, as the root `tsconfig.json`
 * sets it — the compiler's own supported list, never a component format oxlint also lints (`.astro`, `.svelte`,
 * `.vue`), which no tsconfig here compiles. A unit test ties the `allowJs` half to that file.
 */
export const LINT_PROJECT_EXTENSIONS: ReadonlySet<string> = new Set([
  ".cjs",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".mts",
  ".ts",
  ".tsx",
]);

/**
 * The paths whose change can move Prettier's verdict on a file the branch never touched: its config, its ignore
 * file, and the manifest and lockfile that pin its version. A lockfile change is read conservatively — it is not
 * parsed for whether Prettier itself moved.
 */
const PRETTIER_WHOLE_TREE_INPUTS: ReadonlySet<string> = new Set([
  ".prettierrc",
  ".prettierignore",
  "package.json",
  "yarn.lock",
]);

/**
 * What the seat lane leaves to the root typecheck however its oxlint runs: changed-file type checking sees only
 * the files it is handed, so a caller elsewhere broken by a changed signature is never one of them. MEASURED: a
 * caller's TS2554 is reported only once the caller itself is on the file list — change a parameter of one
 * function, then run `node_modules/.bin/oxlint --type-aware --type-check --tsconfig
 * ./config/typescript/tsconfig.lint.json -- <the changed file>`, and again with its caller appended.
 */
export const SEAT_ROOT_TYPECHECK_RESIDUE =
  "root typecheck (an untouched caller broken by a changed signature remains CI's)";

/**
 * Whether a repo-relative path is inside the lint tsconfig's project: a {@link LINT_PROJECT_EXTENSIONS} file
 * under a {@link LINT_PROJECT_ROOTS} root, through no dot-named or {@link LINT_PROJECT_EXCLUDED_DIRECTORIES}
 * directory (the root tsconfig's `**\/.*` and `**\/<name>` excludes). Only such a file may be type-checked:
 * a `.svelte` file under `src/` is linted but compiled by nothing. MEASURED, `desktop/src/main.ts` — a
 * nested project with its own install — reported 24 false compiler errors under the lint tsconfig in a checkout
 * with no `desktop/node_modules`.
 *
 * @param path a repo-relative path
 * @returns whether the lint project includes it
 */
export function isLintProjectPath({ path }: { path: string }): boolean {
  if (!LINT_PROJECT_ROOTS.some((root) => path.startsWith(root)) || !LINT_PROJECT_EXTENSIONS.has(extname(path))) {
    return false;
  }
  const parts = path.split("/");
  const fileName = parts.at(-1)!;
  return (
    !fileName.startsWith(".") &&
    parts.slice(0, -1).every((part) => !part.startsWith(".") && !LINT_PROJECT_EXCLUDED_DIRECTORIES.has(part))
  );
}

/**
 * The changed paths that leave whole-tree Prettier owed to CI, deleted ones included — see
 * {@link PRETTIER_WHOLE_TREE_INPUTS}.
 *
 * @param changedPaths every path the branch changed
 * @returns the trigger paths among them, in path order
 */
export function prettierWholeTreeInputsChanged({
  changedPaths,
}: {
  changedPaths: readonly string[];
}): readonly string[] {
  return changedPaths.filter((path) => PRETTIER_WHOLE_TREE_INPUTS.has(path)).toSorted();
}

/**
 * How many of the oxlint files sit outside the lint project — any at all, and the one oxlint run is not
 * type-checked, because oxlint takes `--type-check` for a whole invocation, never per file.
 *
 * @param seat what the lane resolved
 * @returns the count of changed oxlint files outside the lint project
 */
function outsideLintProject({ seat }: { seat: SeatLintContext }): number {
  return seat.changedOxlintFiles.filter((path) => !isLintProjectPath({ path })).length;
}

/**
 * Whether a registry row runs in the seat lane: everything but the whole-project gates. `oxlint` and `prettier`
 * are kept by name, to be narrowed to the changed files by {@link projectSeatChecks}; every other `exclusive`
 * gate and the other whole-tree CI gate the seat guard names (`WHOLE_TREE_GATES`: `knip`, its cost measured
 * there) are out, and {@link seatUncovered} names each.
 *
 * @param check one registry row
 * @returns whether the seat lane plans it
 */
export function isSeatCheck({ check }: { check: LintCheck }): boolean {
  if (check.name === "oxlint" || check.name === "prettier") {
    return true;
  }
  return check.exclusive !== true && !WHOLE_TREE_GATES.has(check.name);
}

/**
 * The seat lane's checks as they will be spawned: `oxlint` and `prettier` narrowed to the changed files (each
 * dropped when it has none, since either bare walks the whole tree), oxlint run last and alone rather than
 * first, and every check handed the base.
 *
 * @param checks the seat lane's selection, in plan order
 * @param seat what the lane resolved
 * @returns the checks to spawn, in plan order
 */
export function projectSeatChecks({
  checks,
  seat,
}: {
  checks: readonly LintCheck[];
  seat: SeatLintContext;
}): readonly LintCheck[] {
  const projected: LintCheck[] = [];
  for (const check of checks) {
    const env = { ...check.env, [FLOOR_BASE_ENV]: seat.baseSha };
    const narrowed = narrowedRow({ check, env, seat });
    if (narrowed === "dropped") {
      continue;
    }
    projected.push(narrowed);
  }
  return projected;
}

/**
 * One row's seat form: oxlint and prettier narrowed, every other row as it stands with the base added.
 *
 * @param check one row of the seat lane's selection
 * @param env the row's environment with the base added
 * @param seat what the lane resolved
 * @returns the row to spawn, or `"dropped"` when a narrowed gate has no file to take
 */
function narrowedRow({
  check,
  env,
  seat,
}: {
  check: LintCheck;
  env: Readonly<Record<string, string>>;
  seat: SeatLintContext;
}): LintCheck | "dropped" {
  if (check.name === "oxlint") {
    return projectOxlint({ check, env, seat });
  }
  if (check.name === "prettier") {
    return projectPrettier({ check, env, seat });
  }
  return { ...check, env };
}

/**
 * The seat form of the oxlint row: its arguments over the changed files, type-checked when every one of them is
 * in the lint project ({@link isLintProjectPath}). MEASURED on one 16 GB M1, peak resident with and without
 * `--type-check`, one run each: six files 2,466,816 against 2,466,240 KiB; the whole of `src/devLint`
 * 2,574,400 against 2,789,056 KiB — no measurable cost, since the flag reuses the Program the type-aware pass
 * already builds. Reproduce: `bash scripts/tsc-owner.sh --timeout-seconds 300 --grace-seconds 5
 * --rss-ceiling-mib 8192 -- node_modules/.bin/oxlint --type-aware --type-check --tsconfig
 * ./config/typescript/tsconfig.lint.json --deny-warnings -- src/devLint`, with and without the flag.
 *
 * @param check the registry's oxlint row
 * @param env the row's environment with the base added
 * @param seat what the lane resolved
 * @returns the projected row, or `"dropped"` when no changed file is one oxlint lints
 */
function projectOxlint({
  check,
  env,
  seat,
}: {
  check: LintCheck;
  env: Readonly<Record<string, string>>;
  seat: SeatLintContext;
}): LintCheck | "dropped" {
  if (seat.changedOxlintFiles.length === 0) {
    return "dropped";
  }
  const typeCheck = outsideLintProject({ seat }) === 0;
  const flags = check.args
    .filter((arg) => arg !== ".")
    .flatMap((arg) => (typeCheck && arg === "--type-aware" ? [arg, "--type-check"] : [arg]));
  // Rebuilt rather than spread, so `exclusive` cannot ride along and `runsLast` replaces it: a narrowed run
  // still peaks past the bespoke-gate slot (its row in `gateGroups.ts` carries the measurement), so it runs
  // alone, and last, where the lane can withhold it if a lap took the machine meanwhile.
  const args = [...flags, "--no-error-on-unmatched-pattern", "--", ...seat.changedOxlintFiles];
  return { args, cmd: check.cmd, env, name: check.name, runsLast: true };
}

/**
 * The seat form of the prettier row: its check over every changed file that still exists, with Prettier's own
 * `--ignore-unknown` and `.prettierignore` choosing which it formats, and a path that vanished before the spawn
 * tolerated. `--parallel-workers 4` stays for parity with the row's bounded worker policy, not because four is
 * measured best on a short list.
 *
 * @param check the registry's prettier row
 * @param env the row's environment with the base added
 * @param seat what the lane resolved
 * @returns the projected row, or `"dropped"` when no changed file exists
 */
function projectPrettier({
  check,
  env,
  seat,
}: {
  check: LintCheck;
  env: Readonly<Record<string, string>>;
  seat: SeatLintContext;
}): LintCheck | "dropped" {
  if (seat.changedExistingFiles.length === 0) {
    return "dropped";
  }
  const args = [
    ...check.args.filter((arg) => arg !== "."),
    "--ignore-unknown",
    "--no-error-on-unmatched-pattern",
    "--",
    ...seat.changedExistingFiles,
  ];
  return { ...check, args, env };
}

/**
 * Why an `--only` selection the seat lane runs none of came out empty, for each narrowed gate it names: the
 * gate was dropped because this branch handed it no file, which a bare "selected nothing" would not say.
 *
 * @param skipped the selected gates the lane did not spawn
 * @returns one reason per narrowed gate among them, in the order oxlint then prettier
 */
export function seatEmptySelectionReasons({ skipped }: { skipped: readonly string[] }): readonly string[] {
  const reasons: string[] = [];
  if (skipped.includes("oxlint")) {
    reasons.push("the seat lane narrows oxlint to the changed files, and this branch changed none oxlint lints");
  }
  if (skipped.includes("prettier")) {
    reasons.push("the seat lane narrows prettier to the changed files that still exist, and this branch has none");
  }
  return reasons;
}

/**
 * What the seat lane does not cover, in words a seat can act on, derived from the registry so a new
 * whole-project gate is named without anyone editing this: every registry row the lane leaves out, in plan order;
 * whole-tree Prettier when a change can move its verdict on an untouched file; the type check its oxlint skipped
 * when a changed file sits outside the lint project; then the two no seat gate is — whole-tree oxlint and the
 * root typecheck, with the residue that makes it CI's.
 *
 * @param checks the whole registry
 * @param seat what the lane resolved
 * @returns the entries a seat verdict prints
 */
export function seatUncovered({
  checks,
  seat,
}: {
  checks: readonly LintCheck[];
  seat: SeatLintContext;
}): readonly string[] {
  const uncovered = checks.filter((check) => !isSeatCheck({ check })).map((check) => check.name);
  const prettierInputs = prettierWholeTreeInputsChanged({ changedPaths: seat.changedPaths });
  if (prettierInputs.length > 0) {
    uncovered.push(`whole-tree prettier (formatter inputs changed: ${prettierInputs.join(", ")})`);
  }
  const outside = outsideLintProject({ seat });
  if (outside > 0) {
    uncovered.push(
      `changed-file oxlint --type-check (skipped because ${String(outside)} file(s) are outside the lint project; ` +
        "`slopweaver dev targeted-tests` typechecks a site/ or desktop/src/ change)",
    );
  }
  uncovered.push("whole-tree oxlint", SEAT_ROOT_TYPECHECK_RESIDUE);
  return uncovered;
}

/**
 * The lines the seat lane prints before it spawns anything: the base it will judge against, how fresh that is,
 * how many files oxlint is narrowed to and whether it type-checks them, and how many Prettier is.
 *
 * @param seat what the lane resolved
 * @returns the lines, without trailing newlines
 */
export function seatContextLines({ seat }: { seat: SeatLintContext }): readonly string[] {
  return [
    `dev lint --lane seat: base ${seat.baseSha} (merge-base of HEAD and origin/main)`,
    `dev lint --lane seat: origin/main last fetched ${ageLabel({ ms: seat.fetch.ageMs })} ago (${seat.fetch.source})`,
    oxlintScopeLine({ seat }),
    prettierScopeLine({ seat }),
  ];
}

/**
 * The context line naming oxlint's scope and whether it type-checks.
 *
 * @param seat what the lane resolved
 * @returns the line
 */
function oxlintScopeLine({ seat }: { seat: SeatLintContext }): string {
  const count = `changed-file oxlint: ${String(seat.changedOxlintFiles.length)} eligible file(s)`;
  if (seat.changedOxlintFiles.length === 0) {
    return `${count} — not run`;
  }
  const outside = outsideLintProject({ seat });
  if (outside > 0) {
    return `${count} — --type-check skipped because ${String(outside)} file(s) are outside the lint project`;
  }
  return `${count} — --type-check enabled`;
}

/**
 * The context line naming Prettier's scope.
 *
 * @param seat what the lane resolved
 * @returns the line
 */
function prettierScopeLine({ seat }: { seat: SeatLintContext }): string {
  const count = `changed-file prettier: ${String(seat.changedExistingFiles.length)} existing path(s)`;
  if (seat.changedExistingFiles.length === 0) {
    return `${count} — not run`;
  }
  return count;
}
