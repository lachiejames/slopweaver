/**
 * Where one home's floating-note bundles go: `<cache>/hand-note-apps/<key of the home's real path>`, refused for a home
 * with no real path and for a cache root inside the home. Each case builds a real home in a scratch directory, since a
 * home's real path is what the key is taken from.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { slopweaverCacheRoot } from "../../../cacheHome.js";
import { handNoteAppsDir } from "../../../hand/note/noteAppsDir.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { homeKeyOf } from "../../../stateRuntime.js";

describe("handNoteAppsDir", () => {
  let scratch: string;
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "sw-note-apps-"));
  });
  afterEach(() => {
    rmSync(scratch, { force: true, recursive: true });
  });

  it("names <cache>/hand-note-apps/<key of the home's real path>, the same for a symlinked spelling", () => {
    const home = join(scratch, "home");
    mkdirSync(home);
    const link = join(scratch, "link");
    symlinkSync(home, link);
    const root = join(scratch, "cache");
    const expected = join(root, "hand-note-apps", homeKeyOf({ realHome: realpathSync(home) }));
    expect(unwrap(handNoteAppsDir({ home, root }))).toBe(expected);
    expect(unwrap(handNoteAppsDir({ home: link, root }))).toBe(expected);
    expect(homeKeyOf({ realHome: realpathSync(home) })).toMatch(/^[0-9a-f]{32}$/u);
  });

  it("defaults to this process's cache root", () => {
    const home = join(scratch, "home");
    mkdirSync(home);
    expect(unwrap(handNoteAppsDir({ home })).startsWith(join(slopweaverCacheRoot(), "hand-note-apps", ""))).toBe(true);
  });

  it("refuses a home with no real path rather than hashing the string that arrived", () => {
    const home = join(scratch, "absent");
    const named = unwrapErr(handNoteAppsDir({ home, root: join(scratch, "cache") }));
    expect(named.code).toBe("CACHE_HOME_UNAVAILABLE");
    expect(named.message).toContain(`the home ${home} has no real path`);
  });

  it("refuses a cache root inside the home, the home itself included, even before the root exists", () => {
    const home = join(scratch, "home");
    mkdirSync(home);
    const inside = unwrapErr(handNoteAppsDir({ home, root: join(home, "cache", "not-yet") }));
    expect(inside.message).toBe(
      `the cache directory is unavailable: ${join(home, "cache", "not-yet")} is inside the home ${realpathSync(home)}`,
    );
    expect(unwrapErr(handNoteAppsDir({ home, root: home })).code).toBe("CACHE_HOME_UNAVAILABLE");
  });

  it("refuses a cache root that reaches the home through a link", () => {
    const home = join(scratch, "home");
    mkdirSync(home);
    const link = join(scratch, "into-home");
    symlinkSync(home, link);
    expect(unwrapErr(handNoteAppsDir({ home, root: join(link, "cache") })).code).toBe("CACHE_HOME_UNAVAILABLE");
  });
});
