/*
 * The site's half of the home's cache directory, held to the CLI's (`src/cacheHome.ts`, `src/homeCache.ts`): the
 * console serves files the CLI wrote there, so a drift between the two would serve from a directory nothing writes.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { slopweaverCacheRootOf } from "../../../src/cacheHome";
import { homeCachePaths } from "../../../src/homeCache";
import { unwrap } from "../../../src/lib/result";
import { consoleCacheRoot, consoleHomeCacheDir } from "../../lib/consoleHome";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

describe("consoleCacheRoot", () => {
  const cases: readonly { env: Record<string, string>; platform: NodeJS.Platform }[] = [
    { env: {}, platform: "darwin" },
    { env: {}, platform: "linux" },
    { env: { XDG_CACHE_HOME: "/xdg" }, platform: "linux" },
    { env: { SLOPWEAVER_CACHE_HOME: "/override" }, platform: "darwin" },
    { env: { SLOPWEAVER_CACHE_HOME: "  ", XDG_CACHE_HOME: "/xdg" }, platform: "linux" },
  ];

  it("names the root the CLI names, for every platform and override", () => {
    expect(cases.length).toBeGreaterThan(0);
    for (const { env, platform } of cases) {
      expect(consoleCacheRoot({ env, os: platform, userHome: "/Users/someone" })).toBe(
        slopweaverCacheRootOf({ env, platform, userHome: "/Users/someone" }),
      );
    }
  });
});

describe("consoleHomeCacheDir", () => {
  it("is the directory the CLI keeps this home's cache in", () => {
    const base = mkdtempSync(join(tmpdir(), "sw-consolecache-"));
    roots.push(base);
    const home = join(base, "home");
    mkdirSync(home);
    const cacheRoot = join(base, "cache");
    expect(consoleHomeCacheDir({ cacheRoot, home })).toBe(unwrap(homeCachePaths({ cacheRoot, home })).root);
  });

  it("is nothing for a home with no real path", () => {
    expect(consoleHomeCacheDir({ cacheRoot: "/nowhere", home: "/nowhere/no-such-home" })).toBe(undefined);
  });
});
