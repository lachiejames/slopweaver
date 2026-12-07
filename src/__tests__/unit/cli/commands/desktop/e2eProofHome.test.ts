/**
 * The effectful edges of `desktop e2e --proof-home` that need no console: the proof home is made and vetted before
 * anything starts (`e2eProofConsole.ts`), a run with no proof home starts no console, the report's receipt names the
 * proved console, and a run target refuses a proof home with no call before reading any owner state
 * (`e2eRunTarget.ts`). Starting and stopping a real console is the gold proof's, never a unit test's.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  prepareProofHome,
  proofConsoleFor,
  proofConsoleReceipt,
} from "../../../../../cli/commands/desktop/e2eProofConsole.js";
import { e2eRunTargetOf } from "../../../../../cli/commands/desktop/e2eRunTarget.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "e2e-proof-home-"));
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

describe("prepareProofHome", () => {
  it("makes a fresh directory and answers it through every symlink", () => {
    const owner = join(dir, "owner");
    mkdirSync(owner);
    const path = join(dir, "proof");
    expect(unwrap(prepareProofHome({ ownerHome: owner, path }))).toBe(realpathSync(path));
  });

  it("refuses a directory that already holds anything", () => {
    const owner = join(dir, "owner");
    mkdirSync(owner);
    const path = join(dir, "proof");
    mkdirSync(path);
    writeFileSync(join(path, "profile.json"), "{}");
    expect(unwrapErr(prepareProofHome({ ownerHome: owner, path })).message).toBe(
      `--proof-home ${path} cannot hold a proof call: it is not empty — nothing was launched; name a fresh, empty directory`,
    );
  });

  it("refuses an empty directory inside the owner's home", () => {
    const path = join(dir, "proof");
    const refused = unwrapErr(prepareProofHome({ ownerHome: dir, path }));
    expect([refused.code, refused.message.startsWith(`--proof-home ${path} cannot hold a proof call: `)]).toEqual([
      "CALL_PROOF_HOME_UNSAFE",
      true,
    ]);
  });
});

describe("proofConsoleFor and proofConsoleReceipt", () => {
  it("starts no console when the run records into the owner's home", () => {
    const homes = { callStoreHome: "/owner", ownerHome: "/owner", proofHome: undefined };
    expect(unwrap(proofConsoleFor({ target: { checkout: "/main", homes } }))).toBeUndefined();
  });

  it("names the proved console's identity and home, and nothing on the owner's console", () => {
    const record = {
      home: "/proof",
      pid: 41,
      port: 3007,
      production: undefined,
      startedIso: "2026-12-07T00:00:00.000Z",
      worktree: "/w",
    };
    const proofConsole = { checkout: "/w", processStart: "Mon Dec  7 13:30:00 2026", proofHome: "/proof", record };
    expect([proofConsoleReceipt({ proofConsole }), proofConsoleReceipt({ proofConsole: undefined })]).toEqual([
      { home: "/proof", pid: 41, port: 3007, startedIso: "2026-12-07T00:00:00.000Z" },
      undefined,
    ]);
  });
});

describe("e2eRunTargetOf", () => {
  it("refuses a proof home on a run that places no call, before any proof home is made", () => {
    const proofHome = join(dir, "never-made");
    const refused = unwrapErr(e2eRunTargetOf({ calling: false, checkout: dir, home: dir, proofHome }));
    expect([refused.code, refused.message]).toEqual([
      "CALL_PROOF_HOME_UNWANTED",
      "--proof-home records the call leg's calls, and this run places none — pass --call, or drop --proof-home",
    ]);
  });
});
