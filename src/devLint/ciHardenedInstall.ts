/**
 * Where Yarn's hardened-mode lockfile check runs, pinned: once per `ci.yml` lap in one named install, by explicit
 * flags, and nowhere else in that file.
 *
 * Hardened mode (`--check-resolutions --refresh-lockfile`) re-queries registry metadata for every locked package
 * and fails when the lockfile disagrees with the registry, which is what keeps a tampered lockfile from merging.
 * Yarn switches it on by itself in EVERY install on a public pull request, so each of `ci.yml`'s fourteen root
 * installs was a registry round trip on the same lockfile, and one dropped connection in any of them turned the
 * required `build` red. MEASURED: run 47004186627, job unit-1, restored the dependency cache and died in the
 * Resolution step with `write ECANCELED Canceled because of SSL destruction`. Re-read it with
 * `slopweaver github run-log 47004186627 --job unit-1 --from "Resolution step"`.
 *
 * So the root `.yarnrc.yml` turns the automatic check off and {@link HARDENED_CHECK_JOB} runs it by explicit flags.
 * What that keeps, each judged here or by the gate named:
 *
 * - **A lockfile failing the check cannot merge.** The checker is an offload worker, so `build` needs it directly
 *   and its verdict fails unless the checker's result is `success` (`ciOffloadContract.ts`); this file refuses a
 *   checker that stops being one.
 * - **It runs on every event.** The flags do not depend on Yarn's pull-request detection, so `push` and
 *   `merge_group` check the lockfile too, which Yarn's automatic mode never did. A worker carries no `if`.
 * - **No unchecked install writes the cache.** The one cache writer IS the checker
 *   (`CACHE_WRITER_JOB` in `ciDependencyCache.ts` is this constant), and it saves straight after this install.
 * - **The two other lockfiles keep their own check.** `site/` and `desktop/` read the root file too, so each turns
 *   hardened mode back on in its own `.yarnrc.yml`; a workflow outside `ci.yml` cannot `needs` the checker, so its
 *   root install carries the flags itself.
 *
 * The other root installs in `ci.yml` run without the check and are NOT ordered behind it: a pull request already
 * runs its own code on every leg through any test file, so ordering would guard nothing on the runner, and it
 * would put the whole checker job in series before every leg.
 *
 * Its blind spots: an install is recognised by the text `yarn install` in a `run` step, so a bare `yarn`, which Yarn
 * also reads as an install, is not. And it pins which Yarn runs only as far as the judged `.yarnrc.yml` files go
 * (no `yarnPath`, no `plugins`): the `packageManager` pin, Corepack, and an edit to this gate itself are review's to
 * hold, as for the rest of `ci-offload-contract` — a tripwire against drift, not a fence against a committer.
 */
import { parse } from "yaml";
import { isRecord } from "../lib/parsers.js";
import { OFFLOAD_JOB, workerJobs } from "./ciOffloadCommands.js";
import { jobOf, type OffloadFinding, runOf, stepsOf } from "./ciWorkflowRead.js";

/** The one `ci.yml` job whose root install runs the hardened check, and the one job that writes the cache. */
export const HARDENED_CHECK_JOB = "typecheck";

/** Every other root install: the automatic check is off in the root `.yarnrc.yml`. */
export const ROOT_INSTALL = "yarn install --immutable";

/** The hardened check, by explicit flags, running no dependency build step. */
export const HARDENED_ROOT_INSTALL =
  "yarn install --immutable --check-resolutions --refresh-lockfile --mode=skip-build";

/** The workflow whose one root install is the check. */
const CI_WORKFLOW = ".github/workflows/ci.yml";

/** The projects with their own lockfile, each turning hardened mode back on in its own `.yarnrc.yml`. */
const OWN_LOCKFILE_DIRECTORIES: readonly string[] = ["site", "desktop"];

/** A step that installs, by the text of its `run`. */
const INSTALL_PATTERN = /\byarn install\b/;

/**
 * The root install a restoring `ci.yml` job runs straight after its cache restore.
 *
 * @param job the job's name
 * @returns the hardened command for {@link HARDENED_CHECK_JOB}, the ordinary one for every other job
 */
export function rootInstallForJob({ job }: { job: string }): string {
  return job === HARDENED_CHECK_JOB ? HARDENED_ROOT_INSTALL : ROOT_INSTALL;
}

/**
 * Judge every workflow's install steps: in `ci.yml` exactly one root install is the check, in the checker, and
 * every other is ordinary; outside `ci.yml` every root install is the check; and an install in a directory runs
 * only in a project that turns hardened mode back on. The checker must still be a direct need of `build`.
 *
 * @param workflows every workflow file, repo-relative path and text
 * @returns one finding per broken part; an unparseable workflow is unevaluated
 */
export function hardenedInstallFindings({
  workflows,
}: {
  workflows: readonly { readonly path: string; readonly text: string }[];
}): readonly OffloadFinding[] {
  const ci = workflows.find((workflow) => workflow.path === CI_WORKFLOW);
  if (ci === undefined) {
    return [{ line: `${CI_WORKFLOW} is not among the workflows read, so its hardened install went unjudged` }];
  }
  return [
    ...workflows.flatMap((workflow) => workflowInstallFindings({ workflow })),
    ...checkerNeedFindings({ text: ci.text }),
  ];
}

/**
 * One workflow's install steps.
 *
 * @param workflow the workflow's repo-relative path and text
 * @returns one finding per misplaced or misspelled install
 */
function workflowInstallFindings({
  workflow,
}: {
  workflow: { readonly path: string; readonly text: string };
}): OffloadFinding[] {
  const installs = installStepsOf({ workflow });
  if (installs === undefined) {
    return [{ line: `${workflow.path} has no \`jobs\` map this gate can read`, unevaluated: true }];
  }
  const isCi = workflow.path === CI_WORKFLOW;
  const findings = installs.flatMap(({ job, step }): OffloadFinding[] => {
    const where = `\`jobs.${job}\` in ${workflow.path}`;
    const run = runOf({ step });
    const directory = step["working-directory"];
    if (directory !== undefined) {
      return typeof directory === "string" && OWN_LOCKFILE_DIRECTORIES.includes(directory)
        ? []
        : [
            {
              line: `${where} installs in \`${JSON.stringify(directory)}\`, which is not a project whose \`.yarnrc.yml\` turns hardened mode back on (${OWN_LOCKFILE_DIRECTORIES.join(", ")})`,
            },
          ];
    }
    const expected = isCi ? rootInstallForJob({ job }) : HARDENED_ROOT_INSTALL;
    return run === expected
      ? []
      : [{ line: `${where} runs \`${String(run)}\` as its root install, not \`${expected}\`` }];
  });
  const checks = installs.filter(({ step }) => runOf({ step }) === HARDENED_ROOT_INSTALL);
  const checkedOnce =
    !isCi ||
    (checks.length === 1 &&
      checks[0]!.job === HARDENED_CHECK_JOB &&
      checks[0]!.step["working-directory"] === undefined);
  return checkedOnce
    ? findings
    : [
        ...findings,
        {
          line: `${CI_WORKFLOW} runs \`${HARDENED_ROOT_INSTALL}\` ${String(checks.length)} time(s); it runs exactly once, as \`jobs.${HARDENED_CHECK_JOB}\`'s root install`,
        },
      ];
}

/**
 * Every step in a workflow whose `run` installs, with its job's name.
 *
 * @param workflow the workflow's repo-relative path and text
 * @returns the install steps, or `undefined` when the workflow does not parse or has no `jobs` map
 */
function installStepsOf({
  workflow,
}: {
  workflow: { readonly path: string; readonly text: string };
}): { job: string; step: Record<string, unknown> }[] | undefined {
  let parsed: unknown;
  try {
    parsed = parse(workflow.text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || !isRecord(parsed["jobs"])) {
    return undefined;
  }
  return Object.keys(parsed["jobs"]).flatMap((job) => {
    const entry = jobOf({ job, workflow: parsed });
    const steps = entry === undefined ? undefined : stepsOf({ job: entry });
    // A job with no readable steps list runs no install this gate could judge; in `ci.yml`, `ciDependencyCache.ts`
    // refuses one.
    if (steps === undefined) {
      return [];
    }
    return steps
      .filter((step) => {
        const run = runOf({ step });
        return run !== undefined && INSTALL_PATTERN.test(run);
      })
      .map((step) => ({ job, step }));
  });
}

/**
 * Whether the checker is still a worker `build` needs directly: its failure must reach the required context.
 *
 * @param text `ci.yml`'s text
 * @returns one finding when the checker stopped being a direct need of the aggregator
 */
function checkerNeedFindings({ text }: { text: string }): OffloadFinding[] {
  let parsed: unknown;
  try {
    parsed = parse(text);
  } catch {
    return [];
  }
  const aggregator = jobOf({ job: OFFLOAD_JOB, workflow: parsed });
  const needs = aggregator !== undefined && Array.isArray(aggregator["needs"]) ? aggregator["needs"].map(String) : [];
  return workerJobs().includes(HARDENED_CHECK_JOB) && needs.includes(HARDENED_CHECK_JOB)
    ? []
    : [
        {
          line: `\`jobs.${OFFLOAD_JOB}\` does not directly need the worker \`${HARDENED_CHECK_JOB}\`, so a lockfile failing the hardened check would not red the required context`,
        },
      ];
}

/**
 * The keys no judged `.yarnrc.yml` may carry, because each swaps the program a pinned `yarn install` runs: `yarnPath`
 * names any file as Yarn itself, and a plugin can hook the install. Either would let the hardened command's exact
 * text exit 0 having checked nothing, and let the writer cache what it left. Found by Codex review as the
 * counterexample to a gate that pinned the command text alone. Corepack picks Yarn from `packageManager`.
 */
const EXECUTABLE_KEYS: readonly string[] = ["yarnPath", "plugins"];

/** Each judged `.yarnrc.yml`, repo-relative, and the boolean settings it must carry. */
const PINNED_YARNRC: readonly { readonly path: string; readonly settings: Readonly<Record<string, boolean>> }[] = [
  { path: ".yarnrc.yml", settings: { enableHardenedMode: false, enableScripts: false } },
  ...OWN_LOCKFILE_DIRECTORIES.map((directory) => ({
    path: `${directory}/.yarnrc.yml`,
    settings: { enableHardenedMode: true },
  })),
];

/**
 * Judge the three `.yarnrc.yml` files: the root turns the automatic check and dependency scripts off, each project
 * with its own lockfile turns hardened mode back on, and none swaps the Yarn a pinned install runs.
 *
 * @param texts each file's text, keyed by repo-relative path; an absent file is a finding
 * @returns one finding per setting that is not the pinned value and per executable key present
 */
export function yarnrcHardenedFindings({
  texts,
}: {
  texts: Readonly<Record<string, string | undefined>>;
}): readonly OffloadFinding[] {
  return PINNED_YARNRC.flatMap(({ path, settings }): OffloadFinding[] => {
    const text = texts[path];
    if (text === undefined) {
      return [{ line: `${path} was not read, so its Yarn settings went unjudged`, unevaluated: true }];
    }
    let parsed: unknown;
    try {
      parsed = parse(text);
    } catch (error: unknown) {
      return [{ line: `${path} does not parse as YAML: ${String(error)}`, unevaluated: true }];
    }
    const map = isRecord(parsed) ? parsed : {};
    const wrong = Object.entries(settings)
      .filter(([key, value]) => map[key] !== value)
      .map(([key, value]) => ({ line: `${path} does not set \`${key}: ${String(value)}\`` }));
    const swapped = EXECUTABLE_KEYS.filter((key) => key in map).map((key) => ({
      line: `${path} sets \`${key}\`, which swaps the program a pinned \`yarn install\` runs, so the hardened command could pass having checked nothing`,
    }));
    return [...wrong, ...swapped];
  });
}

/** The `.yarnrc.yml` files {@link yarnrcHardenedFindings} judges, repo-relative. */
export const HARDENED_YARNRC_PATHS: readonly string[] = PINNED_YARNRC.map(({ path }) => path);
