/** Where one invocation's passes run and are kept: the runtime scratch and the home cache, never the home itself. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { passPlacement, passPlacementLine } from "../../../../../cli/commands/codex/passPlacement.js";
import { passArtifactRoot } from "../../../../../codex/artifactCache.js";
import { codexPassRuntimePaths } from "../../../../../codex/passRuntimePaths.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { memoryCodexPassPort } from "../../../../codexPassFixture.js";

const minted: string[] = [];

afterEach(() => {
  for (const dir of minted.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("passPlacement", () => {
  it("places the scratch under the runtime directory and the artifact under the home cache, both outside the home", () => {
    const home = mkdtempSync(join(tmpdir(), "codex-placement-home-"));
    minted.push(home);
    const passPort = memoryCodexPassPort();
    const placement = unwrap(passPlacement({ deps: { passPort }, home }));
    expect(placement).toStrictEqual({
      publication: { artifactRoot: unwrap(passArtifactRoot({ home })), home, passPort },
      scratchRoot: unwrap(codexPassRuntimePaths({ home })).scratchRoot,
    });
    expect([placement.scratchRoot, placement.publication.artifactRoot].filter((path) => path.startsWith(home))).toEqual(
      [],
    );
  });

  it("names the scratch as what is missing when the home has no real path", () => {
    const missing = join(tmpdir(), "codex-placement-no-such-home");
    const error = unwrapErr(passPlacement({ deps: { passPort: memoryCodexPassPort() }, home: missing }));
    expect(error.missing).toBe("scratch");
    expect(passPlacementLine({ error, verb: "codex plan" })).toBe(
      `codex plan: no scratch for the pass: ${error.message}`,
    );
  });
});
