/**
 * `listen arm` reports the app's Socket Mode connection budget BEFORE it prints the command, proved through
 * the SHIPPED binary over a real, freshly migrated store (`../../../proofDatabase.ts`).
 *
 * Why this cannot live on the unit lane: the defect being closed is one of TIMING on a real invocation —
 * the arm record was written and `listen status` named a pid while the refusal was still
 * seconds away from a dead process's stderr, so the operator learned the app was at its cap only because a
 * death-watch fired. What has to be true is that a session running `listen arm` sees the count in the same
 * breath as the command it is about to run. Only spawning the binary proves the wiring from the record in the
 * store, through the verb, to the stream a human reads.
 *
 * The reading is a row of the `listener-connections` register. These cases seed the RETIRED `connections.json` in the
 * isolated home, which is the import path production uses: the first store operation of the verb imports it once, so
 * what is proved is both the import and the read. `HOME` and `SLOPWEAVER_HOME` are an isolated temp directory, so a
 * passing run reads nothing from, and writes nothing to, the machine's own state.
 *
 * REQUIRED everywhere, never skipped: without a store the verb cannot read the reading at all, so a run without the
 * admin connection fails naming it rather than switching the suite off. Locally:
 *
 *   STORE_PROOF_ADMIN_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres \
 *     yarn vitest run --config config/vitest/subprocess.ts src/__tests__/subprocess/cli/commands/listen/armConnectionBudget.test.ts
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { STORE_URL_ENV } from "../../../../../store/config.js";
import { accountSandboxChildEnv } from "../../../../accountHomeSandboxChild.js";
import { openProofTemplate, type ProofDatabase, type ProofTemplate, proofAdminUrl } from "../../../proofDatabase.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..");
const BIN = join(repoRoot, "bin", "slopweaver");

describe("listen arm's connection budget, over a real store", () => {
  // Built in the hooks, never at collection.
  let template: ProofTemplate | undefined;
  let database: ProofDatabase;
  let isolatedHome: string;

  beforeAll(async () => {
    const adminUrl = proofAdminUrl();
    if (adminUrl === undefined) {
      throw new Error(
        "STORE_PROOF_ADMIN_URL is unset: `listen arm` reads the connection budget from the store, so this suite needs a throwaway store to run against",
      );
    }
    template = await openProofTemplate({ adminUrl, prefix: "listen_arm_budget_proof" });
  }, 120_000);

  afterAll(async () => {
    // Absent only when `beforeAll` refused for want of a store, which has already failed the suite.
    if (template !== undefined) {
      await template.drop();
    }
  });

  beforeEach(async () => {
    database = await template!.open();
    isolatedHome = mkdtempSync(join(tmpdir(), "slop-armbudget-"));
  }, 60_000);

  afterEach(async () => {
    rmSync(isolatedHome, { force: true, recursive: true });
    await database.drop();
  });

  /** Write the retired connections record the way a pre-store listener wrote it, straight into the isolated home. */
  function recordReading({ contents }: { contents: string }): void {
    mkdirSync(join(isolatedHome, "live", "listener"), { recursive: true });
    writeFileSync(join(isolatedHome, "live", "listener", "connections.json"), contents, "utf8");
  }

  /** Run `listen arm` against the isolated home and this case's store, keeping the two streams apart. */
  function arm({ extra = [] }: { extra?: readonly string[] } = {}): {
    status: number;
    stdout: string;
    stderr: string;
  } {
    const spawned = spawnSync(BIN, ["listen", "arm", "--home", isolatedHome, ...extra], {
      encoding: "utf8",
      env: {
        ...accountSandboxChildEnv(),
        HOME: isolatedHome,
        PATH: process.env["PATH"]!,
        SLOPWEAVER_HOME: isolatedHome,
        [STORE_URL_ENV]: database.storeUrl,
      },
      timeout: 60_000,
    });
    return { status: spawned.status!, stderr: spawned.stderr, stdout: spawned.stdout };
  }

  it("says the arm opens BLIND when nothing has ever connected", () => {
    const result = arm();

    expect(result.status).toBe(0);
    expect(result.stderr).toContain("no Socket Mode connection count has ever been observed");
    expect(result.stderr).toContain("opens blind");
  }, 120_000);

  it("reports the last reading with its age and names it a FLOOR", () => {
    recordReading({
      contents: JSON.stringify({
        armId: "613dcc8e",
        connections: 10,
        observedAtIso: new Date(Date.now() - 300_000).toISOString(),
        pid: 15_770,
      }),
    });

    const result = arm();

    expect(result.stderr).toContain("Slack last reported 10 of 10 Socket Mode connections for this app, 5m ago");
    expect(result.stderr).toContain("(arm 613dcc8e, pid 15770)");
    expect(result.stderr).toContain("FLOOR, not a live count");
    expect(result.stderr).toContain("REFUSED at `hello`");
  }, 120_000);

  it("stays quiet about a refusal when the last reading saw one connection", () => {
    recordReading({
      contents: JSON.stringify({
        connections: 1,
        observedAtIso: new Date(Date.now() - 60_000).toISOString(),
        pid: 37_660,
      }),
    });

    const result = arm();

    expect(result.stderr).toContain("Slack last reported 1 of 10 Socket Mode connections");
    expect(result.stderr).not.toContain("REFUSED at `hello`");
  }, 120_000);

  it("NAMES a corrupt retired record rather than reporting it as never-observed", () => {
    recordReading({ contents: `{"connections":` });

    const result = arm();

    expect(result.stderr).toContain("could not read the last Socket Mode connection count");
    expect(result.stderr).not.toContain("has ever been observed");
  }, 120_000);

  it("keeps stdout the ONE shell line — a session pipes it straight into its own shell", () => {
    recordReading({
      contents: JSON.stringify({ connections: 10, observedAtIso: new Date().toISOString(), pid: 15_770 }),
    });

    const stdout = arm().stdout;

    expect(stdout.trim().split("\n").length).toBe(1);
    expect(stdout).toContain("listen");
    expect(stdout).toContain("--queue");
    expect(stdout).not.toContain("Slack last reported");
  }, 120_000);

  it("carries the reading in --json, as null when there is none", () => {
    const empty: unknown = JSON.parse(arm({ extra: ["--json"] }).stdout);
    expect((empty as { socketConnections: unknown }).socketConnections).toBe(null);
    expect((empty as { socketConnectionsProblem: unknown }).socketConnectionsProblem).toBe(null);

    recordReading({
      contents: JSON.stringify({ connections: 4, observedAtIso: "2026-09-09T17:55:53.000Z", pid: 15_770 }),
    });
    const held: unknown = JSON.parse(arm({ extra: ["--json"] }).stdout);
    expect((held as { socketConnections: { connections: number } }).socketConnections.connections).toBe(4);
    expect((held as { socketConnectionsProblem: unknown }).socketConnectionsProblem).toBe(null);
  }, 120_000);

  it("tells a --json caller a corrupt record APART from one that was never written", () => {
    recordReading({ contents: `{"connections":` });

    const result = arm({ extra: ["--json"] });
    const document: unknown = JSON.parse(result.stdout);

    // Both absences answer `socketConnections: null`, so this field is the only thing keeping them apart.
    expect((document as { socketConnections: unknown }).socketConnections).toBe(null);
    expect((document as { socketConnectionsProblem: string }).socketConnectionsProblem).toContain(
      "could not read the last Socket Mode connection count",
    );
  }, 120_000);

  it("narrates the budget on stderr under --json too, so the human half is never dropped", () => {
    recordReading({
      contents: JSON.stringify({ connections: 10, observedAtIso: new Date().toISOString(), pid: 15_770 }),
    });

    const result = arm({ extra: ["--json"] });

    expect(result.stderr).toContain("Slack last reported 10 of 10 Socket Mode connections");
    expect(result.stdout).not.toContain("Slack last reported");
  }, 120_000);
});
