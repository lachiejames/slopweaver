/**
 * `scripts/plugin-install-deps.sh` installs the plugin's RUNTIME tree only, and never weakens the guard that
 * keeps that tree tied to the manifests the plugin ships.
 *
 * The real script runs against a throwaway plugin root and plugin-data dir, with a fake `yarn` first on
 * `PATH` that records its arguments and working directory. So this proves the script's orchestration — which
 * command it runs, when it runs none, and what it does when an install misbehaves — and not Yarn's own
 * pruning, which was measured separately (the MEASURED block in the script carries the numbers and the repro).
 */

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const SCRIPT = join(repoRoot, "scripts", "plugin-install-deps.sh");

/** The manifests the throwaway plugin root ships. */
const PACKAGE_JSON = '{ "name": "acme-plugin", "dependencies": { "tsx": "4.23.15" } }\n';
const YARN_LOCK = "# acme lockfile\n";

/** How the fake yarn behaves for one run. */
type FakeYarnMode = "ok" | "fail" | "yn-errors" | "rewrite-lock";

/**
 * A `yarn` that logs `<cwd>|<args>` and then behaves as `FAKE_YARN_MODE` says: `ok` installs a `tsx`,
 * `fail` exits 1, `yn-errors` prints six `YN0001` lines the way yarn does and exits 1, `rewrite-lock` installs
 * and then appends to the lockfile it was handed. Before any of that, every newline-separated path in
 * `FAKE_YARN_REQUIRE` must exist relative to its working directory, the way yarn's resolution step opens a
 * `patch:` file, or it exits 3 naming the first one missing.
 */
const FAKE_YARN = [
  "#!/bin/sh",
  'printf \'%s|%s\\n\' "$PWD" "$*" >> "$FAKE_YARN_LOG"',
  "set -f",
  "OLD_IFS=$IFS",
  "IFS='",
  "'",
  "for p in $FAKE_YARN_REQUIRE; do",
  '  if [ ! -f "$p" ]; then echo "YN0001: ENOENT: no such file or directory, open $p"; exit 3; fi',
  "done",
  "IFS=$OLD_IFS",
  'if [ "$FAKE_YARN_MODE" = fail ]; then exit 1; fi',
  'if [ "$FAKE_YARN_MODE" = yn-errors ]; then',
  "  echo 'YN0000: Resolution step'",
  '  for n in 1 2 3 4 5 6; do echo "YN0001: Error: acme failure $n"; done',
  "  exit 1",
  "fi",
  'if [ "$FAKE_YARN_MODE" = rewrite-lock ]; then printf "# rewritten\\n" >> yarn.lock; fi',
  "mkdir -p node_modules/.bin",
  "printf '#!/bin/sh\\n' > node_modules/.bin/tsx",
  "chmod +x node_modules/.bin/tsx",
  "",
].join("\n");

let scratch: string;
let root: string;
let data: string;
let bin: string;
let yarnLog: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "slop-install-deps-")));
  root = join(scratch, "root");
  data = join(scratch, "data");
  bin = join(scratch, "bin");
  yarnLog = join(scratch, "yarn.log");
  mkdirSync(join(root, "stubs", "sharp"), { recursive: true });
  writeFileSync(join(root, "package.json"), PACKAGE_JSON);
  writeFileSync(join(root, "yarn.lock"), YARN_LOCK);
  writeFileSync(join(root, ".yarnrc.yml"), "nodeLinker: node-modules\n");
  writeFileSync(join(root, "stubs", "sharp", "package.json"), '{ "name": "sharp" }\n');
  mkdirSync(bin);
  writeFileSync(join(bin, "yarn"), FAKE_YARN);
  // A no-op corepack, so `corepack enable` can never put a real shim ahead of the fake yarn.
  writeFileSync(join(bin, "corepack"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "yarn"), 0o755);
  chmodSync(join(bin, "corepack"), 0o755);
});

afterEach(() => {
  rmSync(scratch, { force: true, recursive: true });
});

/**
 * Run the real install script against the throwaway root and data dir.
 *
 * @param mode how the fake yarn behaves
 * @param requiredPaths files the fake yarn refuses to run without, relative to the directory it runs in
 * @returns the exit status and stderr
 */
function runInstall({ mode, requiredPaths = [] }: { mode: FakeYarnMode; requiredPaths?: readonly string[] }): {
  status: number | null;
  stderr: string;
} {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FAKE_YARN_LOG: yarnLog,
    FAKE_YARN_MODE: mode,
    FAKE_YARN_REQUIRE: requiredPaths.join("\n"),
    PATH: `${bin}:${process.env["PATH"]!}`,
    PLUGIN_DATA: data,
    PLUGIN_ROOT: root,
  };
  delete env["CLAUDE_PLUGIN_ROOT"];
  delete env["CLAUDE_PLUGIN_DATA"];
  const run = spawnSync("bash", [SCRIPT], { encoding: "utf8", env });
  return { status: run.status, stderr: run.stderr };
}

/** Lay down an already-installed mirror matching the root's manifests. */
function seedInstalledMirror(): void {
  cpSync(join(root, "package.json"), join(data, "cli-deps", "package.json"));
  mkdirSync(join(data, "cli-deps", "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(data, "cli-deps", "yarn.lock"), YARN_LOCK);
  writeFileSync(join(data, "cli-deps", "node_modules", ".bin", "tsx"), "#!/bin/sh\n");
  chmodSync(join(data, "cli-deps", "node_modules", ".bin", "tsx"), 0o755);
}

/**
 * The project files one `patch:` descriptor makes yarn open, as plugin-root-relative paths: the operands after
 * `#`, up to any `::` parameters, split on `&`, percent-decoded, with yarn's builtin patches skipped and the
 * `~/` (project root) or `./` prefix dropped. A path the install could never carry into its own directory — an
 * absolute one, or one climbing out with `..` — throws, so the guard reddens on it rather than passing over it.
 *
 * @param descriptor one value from a `dependencies` or `resolutions` map
 * @returns the relative paths, empty for a value that is not a `patch:` descriptor
 */
function projectPatchPaths({ descriptor }: { descriptor: string }): readonly string[] {
  if (!descriptor.startsWith("patch:")) {
    return [];
  }
  const hash = descriptor.indexOf("#");
  if (hash === -1) {
    return [];
  }
  const [operands] = descriptor.slice(hash + 1).split("::");
  return operands!
    .split("&")
    .map((operand) => decodeURIComponent(operand))
    .filter((operand) => !operand.includes("builtin<"))
    .map((operand) => {
      if (operand.startsWith("/") || operand.split("/").includes("..")) {
        throw new Error(`patch file ${operand} sits outside the plugin root, so no install can carry it`);
      }
      return operand.replace(/^~\//u, "").replace(/^\.\//u, "");
    });
}

/**
 * Every string anywhere inside a parsed JSON value, at any depth. A `patch:` descriptor can sit in any dependency
 * map yarn reads (`dependencies`, `optionalDependencies`, `devDependencies`, `resolutions`), so the guard
 * reads every field rather than naming a list one could fall outside.
 *
 * @param value one parsed JSON node
 * @returns its strings, in document order
 */
function jsonStrings({ value }: { value: unknown }): readonly string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item: unknown) => jsonStrings({ value: item }));
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap((item: unknown) => jsonStrings({ value: item }));
  }
  return [];
}

/**
 * Every project patch file a manifest names, in whichever field it names it.
 *
 * @param manifestText the raw `package.json`
 * @returns the relative paths, deduplicated and sorted so a failure reads the same every run
 */
function referencedPatchPaths({ manifestText }: { manifestText: string }): readonly string[] {
  const descriptors = jsonStrings({ value: JSON.parse(manifestText) as unknown });
  return [...new Set(descriptors.flatMap((descriptor) => projectPatchPaths({ descriptor })))].toSorted();
}

describe("projectPatchPaths", () => {
  it("reads both project forms and skips a builtin operand and a non-patch value", () => {
    expect(
      projectPatchPaths({ descriptor: "patch:acme@npm%3A1.0.0#~/.yarn/patches/acme-npm-1.0.0-abc.patch" }),
    ).toEqual([".yarn/patches/acme-npm-1.0.0-abc.patch"]);
    expect(
      projectPatchPaths({ descriptor: "patch:acme@npm%3A1.0.0#./patches/b.patch&optional!builtin<compat/acme>" }),
    ).toEqual(["patches/b.patch"]);
    expect(projectPatchPaths({ descriptor: "1.0.0" })).toEqual([]);
  });

  it("finds a patch descriptor in any field of the manifest, optionalDependencies included", () => {
    const manifestText = JSON.stringify({
      dependencies: { tsx: "4.23.15" },
      optionalDependencies: { acme: "patch:acme@npm%3A1.0.0#./patches/acme.patch" },
      resolutions: { "acme-sdk@npm:2.0.0": "patch:acme-sdk@npm%3A2.0.0#~/.yarn/patches/acme-sdk.patch" },
    });

    expect(referencedPatchPaths({ manifestText })).toEqual([".yarn/patches/acme-sdk.patch", "patches/acme.patch"]);
  });

  it("throws on a patch file outside the plugin root", () => {
    expect(() => projectPatchPaths({ descriptor: "patch:acme@npm%3A1.0.0#../acme.patch" })).toThrow(
      "sits outside the plugin root",
    );
  });
});

describe("plugin-install-deps.sh", () => {
  /**
   * MEASURED on main 38580255: `package.json` resolved `@openai/codex-sdk` through
   * `#~/.yarn/patches/…patch`, the script never copied `.yarn/patches`, and every SessionStart and compaction
   * failed in yarn's resolution step with `YN0001 … ENOENT … .yarn/patches/…`. Repro, before the fix:
   * `PLUGIN_ROOT=$PWD PLUGIN_DATA=$(mktemp -d) bash scripts/plugin-install-deps.sh`.
   */
  it("carries .yarn/patches into cli-deps, so yarn can open a patch file before it resolves anything", () => {
    mkdirSync(join(root, ".yarn", "patches"), { recursive: true });
    writeFileSync(join(root, ".yarn", "patches", "acme.patch"), "--- a/index.js\n+++ b/index.js\n");

    const run = runInstall({ mode: "ok", requiredPaths: [".yarn/patches/acme.patch"] });

    expect(run.status).toBe(0);
    expect(readFileSync(join(data, "cli-deps", ".yarn", "patches", "acme.patch"), "utf8")).toBe(
      "--- a/index.js\n+++ b/index.js\n",
    );
  });

  it("carries every patch file the REAL package.json names, so a new patch location cannot fail silently", () => {
    const manifestText = readFileSync(join(repoRoot, "package.json"), "utf8");
    const patchPaths = referencedPatchPaths({ manifestText });
    expect(patchPaths.length).toBeGreaterThan(0);
    expect(patchPaths).toContain(".yarn/patches/@openai-codex-sdk-npm-0.163.0-b247d9eff5.patch");
    for (const patchPath of patchPaths) {
      mkdirSync(dirname(join(root, patchPath)), { recursive: true });
      cpSync(join(repoRoot, patchPath), join(root, patchPath));
    }

    const run = runInstall({ mode: "ok", requiredPaths: patchPaths });

    expect(run.stderr).not.toContain("ENOENT");
    expect(run.status).toBe(0);
    for (const patchPath of patchPaths) {
      expect(readFileSync(join(data, "cli-deps", patchPath), "utf8")).toBe(
        readFileSync(join(repoRoot, patchPath), "utf8"),
      );
    }
  });

  it("prints yarn's own error lines, five at most, when the install fails, and leaves no log behind", () => {
    const run = runInstall({ mode: "yn-errors" });

    expect(run.status).toBe(1);
    expect(run.stderr).toBe(
      [
        "[slopweaver] installing CLI runtime dependencies (one-time, ~a minute)…",
        "[slopweaver] yarn: YN0001: Error: acme failure 1",
        "[slopweaver] yarn: YN0001: Error: acme failure 2",
        "[slopweaver] yarn: YN0001: Error: acme failure 3",
        "[slopweaver] yarn: YN0001: Error: acme failure 4",
        "[slopweaver] yarn: YN0001: Error: acme failure 5",
        "[slopweaver] dependency install failed — will retry next session. If no yarn error is shown above, ensure Node + Corepack (or Yarn) are on PATH.",
        "",
      ].join("\n"),
    );
    expect(readdirSync(join(data, "cli-deps")).filter((name) => name.startsWith(".yarn-focus."))).toEqual([]);
  });

  it("installs a fresh mirror with a production-only focus, run inside cli-deps", () => {
    const run = runInstall({ mode: "ok" });

    expect(run.status).toBe(0);
    expect(readFileSync(yarnLog, "utf8")).toBe(`${join(data, "cli-deps")}|workspaces focus --production\n`);
    expect(readFileSync(join(data, "cli-deps", "package.json"), "utf8")).toBe(PACKAGE_JSON);
    expect(readFileSync(join(data, "cli-deps", "yarn.lock"), "utf8")).toBe(YARN_LOCK);
    expect(existsSync(join(data, "cli-deps", "stubs", "sharp", "package.json"))).toBe(true);
  });

  it("sweeps a yarn log a killed install left behind, even on a tree that only matches", () => {
    seedInstalledMirror();
    writeFileSync(join(data, "cli-deps", ".yarn-focus.ABCDEF"), "YN0001: from a run hook.sh killed\n");

    const run = runInstall({ mode: "ok" });

    expect(run.status).toBe(0);
    expect(existsSync(yarnLog)).toBe(false);
    expect(existsSync(join(data, "cli-deps", ".yarn-focus.ABCDEF"))).toBe(false);
  });

  it("runs no install at all when tsx is installed and both manifests match", () => {
    seedInstalledMirror();

    const run = runInstall({ mode: "ok" });

    expect(run.status).toBe(0);
    expect(existsSync(yarnLog)).toBe(false);
  });

  it("reinstalls when only the lockfile moved, since a transitive bump changes yarn.lock alone", () => {
    seedInstalledMirror();
    writeFileSync(join(data, "cli-deps", "yarn.lock"), "# an older acme lockfile\n");

    const run = runInstall({ mode: "ok" });

    expect(run.status).toBe(0);
    expect(readFileSync(yarnLog, "utf8")).toBe(`${join(data, "cli-deps")}|workspaces focus --production\n`);
    expect(readFileSync(join(data, "cli-deps", "yarn.lock"), "utf8")).toBe(YARN_LOCK);
  });

  it("refuses an install that rewrote the lockfile, clearing both markers so the next session retries", () => {
    const run = runInstall({ mode: "rewrite-lock" });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain("rewrote package.json or yarn.lock");
    expect(existsSync(join(data, "cli-deps", "package.json"))).toBe(false);
    expect(existsSync(join(data, "cli-deps", "yarn.lock"))).toBe(false);
  });

  it("clears both markers when the install itself fails", () => {
    const run = runInstall({ mode: "fail" });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain("dependency install failed");
    expect(existsSync(join(data, "cli-deps", "package.json"))).toBe(false);
    expect(existsSync(join(data, "cli-deps", "yarn.lock"))).toBe(false);
  });
});
