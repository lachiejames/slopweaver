/**
 * The evidence `codex supersede` judges, read the way the judged branch's readers see it.
 *
 * The verb's own cases (`./supersedeVerb.test.ts`) drive this read end to end; these pin its two contracts
 * directly: the register's rows arrive whole beside the scans, and a register that cannot be read refuses rather
 * than reading as empty, because what is already retired decides whether a retirement is a second one.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readSupersedeEvidence } from "../../../../cli/commands/codex/supersedeEvidence.js";
import type { Supersession } from "../../../../codex/supersession.js";
import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { memoryCodexPassPort } from "../../../codexPassFixture.js";
import { memoryFallbackRegisterPort } from "../../../fallbackRegisterFixture.js";
import { memorySupersessionPort, unavailableSupersessionPort } from "../../../landingRegistersFixture.js";
import { gitInTemp, REAL_GIT_TIMEOUT_MS } from "../../../tempGitRepo.js";

/** The one no-tree row a case seeds into the register. */
const ROW: Supersession = {
  artifactId: "9bdb9fd8",
  atIso: "2026-08-02T01:30:00.000Z",
  branch: "feature",
  kind: "no-tree",
  mode: "plan",
  pass: "p2",
  reason: "fcc30b6b re-planned on a captured tree",
  replacedBy: "fcc30b6b",
};

describe("the evidence codex supersede judges", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  /** A throwaway directory this block owns. */
  function scratch({ label }: { label: string }): string {
    const dir = mkdtempSync(join(tmpdir(), `sw-supev-${label}-`));
    dirs.push(dir);
    return dir;
  }

  /** A one-commit checkout on `feature`. */
  function checkout(): string {
    const dir = scratch({ label: "repo" });
    gitInTemp({ args: ["init", "--initial-branch=feature"], cwd: dir });
    gitInTemp({ args: ["config", "user.email", "dev@example.invalid"], cwd: dir });
    gitInTemp({ args: ["config", "user.name", "Dev"], cwd: dir });
    writeFileSync(join(dir, "a.txt"), "one\n");
    gitInTemp({ args: ["add", "-A"], cwd: dir });
    gitInTemp({ args: ["commit", "-m", "first"], cwd: dir });
    return dir;
  }

  it("carries the register's rows beside an empty home's scans", async () => {
    const home = scratch({ label: "home" });
    const supersessions = memorySupersessionPort();
    unwrap(await supersessions.append({ home, row: ROW }));
    const evidence = await readSupersedeEvidence({
      branch: "feature",
      fallbackPort: memoryFallbackRegisterPort(),
      home,
      passPort: memoryCodexPassPort(),
      repoRoot: checkout(),
      supersessions,
    });
    expect(evidence.isOk()).toBe(true);
    const { retired, scan } = unwrap(evidence);
    expect([scan.records, [...retired.keys()], retired.get("9bdb9fd8")]).toEqual([[], ["9bdb9fd8"], ROW]);
  });

  it("refuses when the register cannot be read, rather than reading nothing as retired", async () => {
    const evidence = await readSupersedeEvidence({
      branch: "feature",
      fallbackPort: memoryFallbackRegisterPort(),
      home: scratch({ label: "home" }),
      passPort: memoryCodexPassPort(),
      repoRoot: checkout(),
      supersessions: unavailableSupersessionPort(),
    });
    expect(unwrapErr(evidence)).toContain("ECONNREFUSED");
  });
});
