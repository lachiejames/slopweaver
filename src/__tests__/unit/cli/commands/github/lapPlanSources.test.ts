/*
 * The lap's plan sources carry the lap-seat gate's modules and the list's own module. Without them a running CLI
 * holding a stale gate could let an off-seat session lap while every listed file read the same as the head.
 *
 * They also carry EVERY `lap*.ts` module beside the list, read from the directory rather than restated, so a new
 * module fails here instead of waiting for a reviewer: four train modules once went unlisted and were found by a
 * description review, and this test, run against that list, found `lapDryRunArgs` unlisted too.
 */

import { readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { LAP_PLAN_SOURCES } from "../../../../../cli/commands/github/lapPlanSources.js";
import { repoRootOf } from "../../../../../lib/gitRepo.js";

const GITHUB_COMMANDS = "src/cli/commands/github";

/**
 * A `lap*.ts` module of this directory that is deliberately NOT a plan source, keyed by file name, each with the
 * reason a stale running copy of it could not change what a lap computes or whether it may run. Empty today.
 */
const NOT_PLAN_SOURCES: ReadonlyMap<string, string> = new Map();

describe("LAP_PLAN_SOURCES", () => {
  it("lists each lap-seat gate module and its own module", () => {
    expect(LAP_PLAN_SOURCES).toContain(`${GITHUB_COMMANDS}/lapSeat.ts`);
    expect(LAP_PLAN_SOURCES).toContain(`${GITHUB_COMMANDS}/lapSeatRun.ts`);
    expect(LAP_PLAN_SOURCES).toContain(`${GITHUB_COMMANDS}/lapSeatStore.ts`);
    expect(LAP_PLAN_SOURCES).toContain(`${GITHUB_COMMANDS}/lapSeatUsage.ts`);
    expect(LAP_PLAN_SOURCES).toContain(`${GITHUB_COMMANDS}/lapPlanSources.ts`);
  });

  it("lists every lap module in its directory, bar a named exclusion", () => {
    const directory = join(repoRootOf({ importMetaUrl: import.meta.url }), GITHUB_COMMANDS);
    const modules = readdirSync(directory).filter((name) => /^lap[A-Z]\w*\.ts$/u.test(name));
    expect(modules.length).toBeGreaterThan(0);
    const unlisted = modules.filter(
      (name) => !NOT_PLAN_SOURCES.has(name) && !LAP_PLAN_SOURCES.includes(`${GITHUB_COMMANDS}/${name}`),
    );
    expect(unlisted).toEqual([]);
  });

  it("excludes only a module that exists and is not also listed", () => {
    const directory = join(repoRootOf({ importMetaUrl: import.meta.url }), GITHUB_COMMANDS);
    const present = new Set(readdirSync(directory));
    const stale = [...NOT_PLAN_SOURCES.keys()].filter(
      (name) => !present.has(name) || LAP_PLAN_SOURCES.includes(`${GITHUB_COMMANDS}/${name}`),
    );
    expect(stale).toEqual([]);
  });
});
