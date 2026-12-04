import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CACHE_WRITER_JOB } from "../../../devLint/ciDependencyCache.js";
import {
  HARDENED_CHECK_JOB,
  HARDENED_ROOT_INSTALL,
  HARDENED_YARNRC_PATHS,
  hardenedInstallFindings,
  ROOT_INSTALL,
  rootInstallForJob,
  yarnrcHardenedFindings,
} from "../../../devLint/ciHardenedInstall.js";
import { readWorkflowFiles } from "../../../devLint/ciWorkflowActions.js";
import { repoRootOf } from "../../../lib/gitRepo.js";

const CI = ".github/workflows/ci.yml";
const OTHER = ".github/workflows/pr-body-gate.yml";

/** A `ci.yml` with the checker, one ordinary root leg, a cold project and the aggregator needing both workers. */
const ciText = ({
  checker = HARDENED_ROOT_INSTALL,
  leg = ROOT_INSTALL,
  needs = "[lint, typecheck]",
  siteDirectory = "site",
}: {
  checker?: string;
  leg?: string;
  needs?: string;
  siteDirectory?: string;
} = {}): string =>
  [
    "jobs:",
    "  typecheck:",
    "    steps:",
    `      - run: ${checker}`,
    "  lint:",
    "    steps:",
    `      - run: ${leg}`,
    "  site:",
    "    steps:",
    `      - working-directory: ${siteDirectory}`,
    `        run: ${ROOT_INSTALL}`,
    "  build:",
    `    needs: ${needs}`,
    "    steps:",
    `      - run: ${ROOT_INSTALL}`,
    "",
  ].join("\n");

const otherText = ({ install }: { install: string }): string =>
  ["jobs:", "  dev-gate:", "    steps:", `      - run: ${install}`, ""].join("\n");

const lines = ({ findings }: { findings: readonly { line: string }[] }): string[] =>
  findings.map((finding) => finding.line);

describe("rootInstallForJob", () => {
  it("names the hardened install for the checker alone", () => {
    expect([HARDENED_CHECK_JOB, "lint", "build"].map((job) => rootInstallForJob({ job }))).toEqual([
      "yarn install --immutable --check-resolutions --refresh-lockfile --mode=skip-build",
      "yarn install --immutable",
      "yarn install --immutable",
    ]);
  });

  // The cache-poisoning half: the entry every later run on main restores is the checked install's tree.
  it("makes the one cache writer the checker", () => {
    expect(CACHE_WRITER_JOB).toBe(HARDENED_CHECK_JOB);
  });
});

describe("hardenedInstallFindings", () => {
  it("accepts one hardened root install in the checker, ordinary legs and a hardened install elsewhere", () => {
    const workflows = [
      { path: CI, text: ciText() },
      { path: OTHER, text: otherText({ install: HARDENED_ROOT_INSTALL }) },
    ];
    expect(hardenedInstallFindings({ workflows })).toEqual([]);
  });

  it("refuses a checker that runs the ordinary install, so the check runs nowhere", () => {
    expect(
      lines({
        findings: hardenedInstallFindings({ workflows: [{ path: CI, text: ciText({ checker: ROOT_INSTALL }) }] }),
      }),
    ).toEqual([
      `\`jobs.typecheck\` in ${CI} runs \`${ROOT_INSTALL}\` as its root install, not \`${HARDENED_ROOT_INSTALL}\``,
      `${CI} runs \`${HARDENED_ROOT_INSTALL}\` 0 time(s); it runs exactly once, as \`jobs.typecheck\`'s root install`,
    ]);
  });

  it("refuses a second hardened install on another leg, which puts the registry back on its path", () => {
    expect(
      lines({
        findings: hardenedInstallFindings({ workflows: [{ path: CI, text: ciText({ leg: HARDENED_ROOT_INSTALL }) }] }),
      }),
    ).toEqual([
      `\`jobs.lint\` in ${CI} runs \`${HARDENED_ROOT_INSTALL}\` as its root install, not \`${ROOT_INSTALL}\``,
      `${CI} runs \`${HARDENED_ROOT_INSTALL}\` 2 time(s); it runs exactly once, as \`jobs.typecheck\`'s root install`,
    ]);
  });

  it("refuses a root install outside ci.yml without the flags, since it cannot need the checker", () => {
    const workflows = [
      { path: CI, text: ciText() },
      { path: OTHER, text: otherText({ install: ROOT_INSTALL }) },
    ];
    expect(lines({ findings: hardenedInstallFindings({ workflows }) })).toEqual([
      `\`jobs.dev-gate\` in ${OTHER} runs \`${ROOT_INSTALL}\` as its root install, not \`${HARDENED_ROOT_INSTALL}\``,
    ]);
  });

  it("refuses an install in a directory whose .yarnrc.yml is not pinned to turn hardened mode back on", () => {
    expect(
      lines({
        findings: hardenedInstallFindings({ workflows: [{ path: CI, text: ciText({ siteDirectory: "docs" }) }] }),
      }),
    ).toEqual([
      `\`jobs.site\` in ${CI} installs in \`"docs"\`, which is not a project whose \`.yarnrc.yml\` turns hardened mode back on (site, desktop)`,
    ]);
  });

  it("refuses an aggregator that stops needing the checker, so a failed check would not red the required context", () => {
    expect(
      lines({ findings: hardenedInstallFindings({ workflows: [{ path: CI, text: ciText({ needs: "[lint]" }) }] }) }),
    ).toEqual([
      "`jobs.build` does not directly need the worker `typecheck`, so a lockfile failing the hardened check would not red the required context",
    ]);
  });

  it("reports an unparseable workflow as unevaluated, never clean", () => {
    expect(hardenedInstallFindings({ workflows: [{ path: CI, text: "jobs: [unclosed" }] })).toEqual([
      { line: `${CI} has no \`jobs\` map this gate can read`, unevaluated: true },
    ]);
  });

  it("refuses a workflow set with no ci.yml", () => {
    expect(
      lines({
        findings: hardenedInstallFindings({
          workflows: [{ path: OTHER, text: otherText({ install: HARDENED_ROOT_INSTALL }) }],
        }),
      }),
    ).toEqual([`${CI} is not among the workflows read, so its hardened install went unjudged`]);
  });

  it("holds on the repository's real workflows", () => {
    const workflows = readWorkflowFiles({ root: repoRootOf({ importMetaUrl: import.meta.url }) });
    expect(workflows.length).toBeGreaterThan(0);
    expect(hardenedInstallFindings({ workflows })).toEqual([]);
  });
});

describe("yarnrcHardenedFindings", () => {
  const clean = {
    ".yarnrc.yml": "enableHardenedMode: false\nenableScripts: false\n",
    "desktop/.yarnrc.yml": "enableHardenedMode: true\n",
    "site/.yarnrc.yml": "enableHardenedMode: true\n",
  };

  it("accepts the root off, scripts off, and both own-lockfile projects back on", () => {
    expect(yarnrcHardenedFindings({ texts: clean })).toEqual([]);
  });

  it("refuses a root that leaves Yarn's automatic check on, or scripts unset", () => {
    expect(
      lines({ findings: yarnrcHardenedFindings({ texts: { ...clean, ".yarnrc.yml": "nodeLinker: node-modules\n" } }) }),
    ).toEqual([
      ".yarnrc.yml does not set `enableHardenedMode: false`",
      ".yarnrc.yml does not set `enableScripts: false`",
    ]);
  });

  // Yarn reads the root file from site/ too, so without the child line the root `false` would switch site's check off.
  it("refuses a project with its own lockfile that does not turn hardened mode back on", () => {
    expect(
      lines({
        findings: yarnrcHardenedFindings({ texts: { ...clean, "site/.yarnrc.yml": "enableHardenedMode: false\n" } }),
      }),
    ).toEqual(["site/.yarnrc.yml does not set `enableHardenedMode: true`"]);
  });

  it("reports an absent file as unevaluated", () => {
    expect(yarnrcHardenedFindings({ texts: { ...clean, "desktop/.yarnrc.yml": undefined } })).toEqual([
      { line: "desktop/.yarnrc.yml was not read, so its Yarn settings went unjudged", unevaluated: true },
    ]);
  });

  // Codex review's counterexample: `yarnPath` naming a no-op file let the hardened command's exact text exit 0.
  it("refuses a yarnPath or plugins entry in any judged file, which swaps the Yarn a pinned install runs", () => {
    const texts = {
      ...clean,
      ".yarnrc.yml": `${clean[".yarnrc.yml"]}yarnPath: stubs/sharp/index.js\n`,
      "site/.yarnrc.yml": `${clean["site/.yarnrc.yml"]}plugins:\n  - path: .yarn/plugins/noop.cjs\n`,
    };
    expect(lines({ findings: yarnrcHardenedFindings({ texts }) })).toEqual([
      ".yarnrc.yml sets `yarnPath`, which swaps the program a pinned `yarn install` runs, so the hardened command could pass having checked nothing",
      "site/.yarnrc.yml sets `plugins`, which swaps the program a pinned `yarn install` runs, so the hardened command could pass having checked nothing",
    ]);
  });

  it("holds on the repository's real files", () => {
    const root = repoRootOf({ importMetaUrl: import.meta.url });
    const texts = Object.fromEntries(
      HARDENED_YARNRC_PATHS.map((path) => [path, readFileSync(join(root, path), "utf8")]),
    );
    expect(HARDENED_YARNRC_PATHS.length).toBe(3);
    expect(yarnrcHardenedFindings({ texts })).toEqual([]);
  });
});
