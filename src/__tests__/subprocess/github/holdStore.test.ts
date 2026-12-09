/**
 * The merge hold and its journal over the WHOLE production seam: the shipped `bin/slopweaver` spawned against a real,
 * freshly migrated store, one database per case copied from a template migrated once (`../proofDatabase.ts`). The
 * unit suites prove the ports over in-memory stores; this file proves what only a real store can — `github hold`
 * writes the `github-merge-holds` row and a `github-hold-ledger` line and NO home file, a fresh process reads the hold
 * back, and a retired `merge-hold.json` is imported once and inert afterwards (spec § 7.3).
 *
 * REQUIRED in CI (the subprocess job names `STORE_PROOF_ADMIN_URL`), opt-in locally; the command is in
 * `../proofDatabase.ts`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { mergeHoldDocument } from "../../../outbound/github/mergeHold.js";
import { stateHomePaths } from "../../../stateHome.js";
import { STORE_URL_ENV } from "../../../store/config.js";
import { accountSandboxChildEnv } from "../../accountHomeSandboxChild.js";
import { openProofTemplate, type ProofDatabase, type ProofTemplate, proofAdminUrl } from "../proofDatabase.js";

const ADMIN_URL = proofAdminUrl();

/** The shipped entrypoint, run exactly as an operator runs it. */
const BIN = fileURLToPath(new URL("../../../../bin/slopweaver", import.meta.url));

/** One hold a build before the move left in the retired file. */
const SEEDED = {
  atIso: "2026-12-09T00:00:00.000Z",
  holder: "a-retired-session",
  pr: 7,
  repo: "acme/widgets",
  staleMinutes: 100_000_000,
  staleWarnedAtIso: undefined,
  why: "seeded before the move",
};

describe.skipIf(ADMIN_URL === undefined)("the merge hold through the shipped CLI, over a real store", () => {
  // Built in the hooks, never at collection: `skipIf` still runs this body.
  let template: ProofTemplate;
  let database: ProofDatabase;
  let root: string;
  let home: string;

  beforeAll(async () => {
    template = await openProofTemplate({ adminUrl: ADMIN_URL!, prefix: "merge_hold_proof" });
  }, 120_000);

  afterAll(async () => {
    await template.drop();
  });

  beforeEach(async () => {
    database = await template.open();
    root = mkdtempSync(join(tmpdir(), "sw-hold-proof-"));
    home = join(root, ".slopweaver");
    mkdirSync(home, { recursive: true });
  }, 60_000);

  afterEach(async () => {
    rmSync(root, { force: true, recursive: true });
    await database.drop();
  });

  /** Run the shipped binary against this case's store, with no other inherited environment. */
  function run({ args }: { args: readonly string[] }): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(BIN, [...args, "--home", home], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...accountSandboxChildEnv(),
        HOME: root,
        PATH: process.env["PATH"]!,
        [STORE_URL_ENV]: database.storeUrl,
      },
      input: "",
      timeout: 60_000,
    });
    return { status: result.status, stderr: result.stderr, stdout: result.stdout };
  }

  /** `github hold --status --json`, as `repo#pr` per standing hold. */
  function status(): readonly string[] {
    const shown = run({ args: ["github", "hold", "--status", "--json"] });
    expect(shown.status).toBe(0);
    const document = JSON.parse(shown.stdout) as { holds: readonly { repo: string; pr: number }[] };
    return document.holds.map((hold) => `${hold.repo}#${String(hold.pr)}`);
  }

  it("places a hold in the store, reads it back from a fresh process, and writes no home file", () => {
    const held = run({ args: ["github", "hold", "--pr", "1", "--repo", "acme/widgets", "--why", "home-write proof"] });

    expect(held.status).toBe(0);
    expect(held.stdout.split("\n")[0]).toBe(
      "held: acme/widgets#1 owns the merge queue — every other pull request in that repository is refused by " +
        "`slopweaver github merge` and `slopweaver github enqueue` until it is released.",
    );
    expect(status()).toEqual(["acme/widgets#1"]);
    expect(existsSync(stateHomePaths({ home }).live.github.mergeHoldJson)).toBe(false);
    expect(existsSync(stateHomePaths({ home }).live.github.holdLedgerJsonl)).toBe(false);
  }, 120_000);

  it("journals the hold and its release in the store, and --history reads both back", () => {
    expect(run({ args: ["github", "hold", "--pr", "1", "--repo", "acme/widgets", "--why", "w"] }).status).toBe(0);
    expect(run({ args: ["github", "release", "--pr", "1", "--repo", "acme/widgets", "--sha", "abc1234"] }).status).toBe(
      0,
    );

    const history = run({ args: ["github", "hold", "--history", "--json"] });

    expect(history.status).toBe(0);
    const rows = (JSON.parse(history.stdout) as { rows: readonly { kind: string; pr: number; sha?: string }[] }).rows;
    expect(rows.map((row) => [row.kind, row.pr])).toEqual([
      ["held", 1],
      ["released", 1],
    ]);
    expect(status()).toEqual([]);
  }, 120_000);

  it("imports a retired merge-hold.json once, and an edit to the file afterwards changes nothing", () => {
    const path = stateHomePaths({ home }).live.github.mergeHoldJson;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(mergeHoldDocument({ holds: [SEEDED] })));
    expect(status()).toEqual(["acme/widgets#7"]);

    writeFileSync(path, JSON.stringify(mergeHoldDocument({ holds: [{ ...SEEDED, pr: 99, repo: "acme/edited" }] })));

    expect(status()).toEqual(["acme/widgets#7"]);
  }, 120_000);

  it("refuses to report a hold from a retired file it cannot decode, rather than reading nothing held", () => {
    const path = stateHomePaths({ home }).live.github.mergeHoldJson;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ holds: [{ repo: "acme/widgets" }], version: 1 }));

    const shown = run({ args: ["github", "hold", "--status"] });

    expect(shown.status).toBe(1);
    expect(shown.stdout).toContain("the merge hold's one-time import could not read");
  }, 120_000);
});
