/**
 * The state home a spawn's app card closes under is always absolute: the card runs its close from the app's own
 * working directory, where a relative home would name somewhere else. Pure path resolution, nothing opened.
 */
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { slopweaverHome } from "../../../homeDir.js";
import { absoluteLedgerHome } from "../../../sessionHarness/harnessLauncher.js";

describe("absoluteLedgerHome", () => {
  it("resolves a relative home the spawn named against this process's directory", () => {
    expect(absoluteLedgerHome({ home: "acme/state" })).toBe(resolve(process.cwd(), "acme/state"));
  });

  it("keeps an absolute home the spawn named exactly", () => {
    expect(absoluteLedgerHome({ home: "/acme/state" })).toBe("/acme/state");
  });

  it("names the environment's own home, absolute, when the spawn named none", () => {
    expect(absoluteLedgerHome({ home: undefined })).toBe(resolve(slopweaverHome()));
  });
});
