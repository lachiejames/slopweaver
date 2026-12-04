/**
 * Only the chair-successor launcher names its own marker. `CHAIR_SUCCESSOR_LAUNCHER` lets a `role: supervisor` doc
 * boot Fable with no `ALLOW_FABLE_OVERRIDE` (`../../../cmux/chairSuccessorLauncher.ts`), and an exported value is no
 * capability by itself: any module could import it and carry an ordinary spawn past the refusal. So this holds the
 * one production owner, and a new caller fails here the day it is written.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Where each name may appear in production source, relative to `src/`. */
const OWNERS: Readonly<Record<string, readonly string[]>> = {
  CHAIR_SUCCESSOR_LAUNCHER: ["cli/commands/supervisor/chairSuccessorLaunch.ts", "cmux/chairSuccessorLauncher.ts"],
  runChairSuccessorSpawn: ["cli/commands/cmux/run.ts", "cli/commands/supervisor/chairSuccessorLaunch.ts"],
};

/** Every production `.ts` file under `src/`, test trees excluded, relative to `src/`. */
function productionSources(): readonly string[] {
  return readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => relative(SRC, join(entry.parentPath, entry.name)))
    .filter((path) => !path.startsWith("__tests__"));
}

describe("the chair-successor launcher's marker", () => {
  it("is named in production only by the launcher, the spawn runner and its own module", () => {
    const sources = productionSources();
    expect(sources.length).toBeGreaterThan(0);
    const named = Object.fromEntries(
      Object.keys(OWNERS).map((name) => [
        name,
        sources.filter((path) => new RegExp(`\\b${name}\\b`).test(readFileSync(join(SRC, path), "utf8"))).toSorted(),
      ]),
    );
    expect(named).toEqual(OWNERS);
  });
});
