import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CACHE_HOME_VAR } from "../../../cacheHome.js";
import { homeCachePaths } from "../../../homeCache.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { packForStorage } from "../../../talk/contextPack.js";
import { readStoredPack, talkPackCachePath } from "../../../talk/packCache.js";
import { EMPTY } from "./contextPackFixture.js";

/** Ten minutes after the fixture pack was built. */
const NOW = "2026-09-24T14:08:00.000Z";

describe("the context pack's cache", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "pack-cache-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("keeps the pack under the home's cache directory, never under the home", () => {
    const path = unwrap(talkPackCachePath({ home }));
    expect(path).toBe(join(unwrap(homeCachePaths({ home })).root, "talk", "pack.json"));
    expect(path.startsWith(join(process.env[CACHE_HOME_VAR]!, "homes"))).toBe(true);
  });

  it("carries the cached pack into the mint", () => {
    const path = unwrap(talkPackCachePath({ home }));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(packForStorage({ pack: EMPTY })));
    const read = unwrap(readStoredPack({ home, nowIso: NOW }));
    expect(read.kind).toBe("embedded");
    expect((read as { builtIso: string }).builtIso).toBe(EMPTY.builtIso);
  });

  it("leaves the pack out when none is cached, and never reads the retired home file", () => {
    const retired = join(home, "talk", "pack.json");
    mkdirSync(dirname(retired), { recursive: true });
    const retiredText = JSON.stringify(packForStorage({ pack: EMPTY }));
    writeFileSync(retired, retiredText);
    expect(unwrap(readStoredPack({ home, nowIso: NOW }))).toEqual({
      kind: "left-out",
      why: "no pack has been written — `slopweaver talk pack --write`",
    });
    expect(readFileSync(retired, "utf8")).toBe(retiredText);
  });

  it("leaves out something that is not a regular file, without reading it", () => {
    const path = unwrap(talkPackCachePath({ home }));
    mkdirSync(path, { recursive: true });
    expect(unwrap(readStoredPack({ home, nowIso: NOW }))).toEqual({
      kind: "left-out",
      why: `${path} is not a regular file`,
    });
  });

  it("refuses, typed, a home whose cache directory cannot be resolved", () => {
    const read = readStoredPack({ home: join(home, "absent"), nowIso: NOW });
    expect(read.isErr()).toBe(true);
    expect(unwrapErr(read).code).toBe("HOME_CACHE_UNAVAILABLE");
  });
});
