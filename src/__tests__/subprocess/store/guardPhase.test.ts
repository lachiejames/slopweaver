/**
 * A store whose migration journal reads `current` but whose guard phase is behind the code, over a REAL Postgres —
 * the shape one landing left: the Queue's 21 notify triggers added to the guard phase with no migration file, so
 * no verb re-ran the guards and `store verify` read clean on a store lacking every one.
 *
 * Each case copies a freshly migrated template, then removes the receipt and the 21 notify triggers. `store verify`
 * must name both; the door must re-apply the guard phase only when the fixture checkout's `origin/main` declares this
 * code's fingerprint, and in every other case open the store unchanged — never refuse, never retry.
 *
 * REQUIRED in CI (the subprocess job names `STORE_PROOF_ADMIN_URL`), opt-in locally; the command is in
 * `../proofDatabase.ts`.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { unwrap } from "../../../lib/result.js";
import { ALLOW_STALE_STORE_ENV, connectStore } from "../../../store/client.js";
import { STORE_URL_ENV } from "../../../store/config.js";
import { storeErrorLines } from "../../../store/errors.js";
import { declaredGuardTriggers, guardPhaseFingerprint } from "../../../store/guardPhase.js";
import { GUARD_PHASE_FINGERPRINT_PATH } from "../../../store/guardPhaseStore.js";
import { verifyStore } from "../../../store/lifecycle.js";
import { MIGRATIONS_DIR, postMigrationStatements } from "../../../store/migrate.js";
import { GUARD_PHASE_RECEIPT_ID } from "../../../store/schema/guardPhase.js";
import { QUEUE_CHANGE_TRIGGERS } from "../../../store/schema/queueChangeNotify.js";
import { gitInTemp } from "../../tempGitRepo.js";
import { openProofTemplate, type ProofDatabase, type ProofTemplate, proofAdminUrl } from "../proofDatabase.js";

const ADMIN_URL = proofAdminUrl();

/** This tree, whose committed migrations the template was migrated through. */
const TREE = fileURLToPath(new URL("../../../../", import.meta.url));

/** The fingerprint of this code's guard phase. */
const CODE = guardPhaseFingerprint({ statements: postMigrationStatements() });

/** A fingerprint some other guard phase would have. */
const OTHER = guardPhaseFingerprint({ statements: ["select 1"] });

describe.skipIf(ADMIN_URL === undefined)("a store whose guard phase is behind its code, over a real store", () => {
  // Built in the hooks, never at collection: `skipIf` still runs this body.
  let template: ProofTemplate;
  let database: ProofDatabase;
  let root: string;
  let home: string;

  beforeAll(async () => {
    template = await openProofTemplate({ adminUrl: ADMIN_URL!, prefix: "guard_phase_proof" });
  }, 120_000);

  afterAll(async () => {
    await template.drop();
  });

  beforeEach(async () => {
    database = await template.open();
    root = mkdtempSync(join(tmpdir(), "sw-guard-"));
    home = join(root, ".slopweaver");
    mkdirSync(home, { recursive: true });
  }, 60_000);

  afterEach(async () => {
    rmSync(root, { force: true, recursive: true });
    await database.drop();
  });

  /**
   * A checkout holding this tree's migrations, with `origin/main` declaring `landed` as its guard fingerprint — or
   * with no `origin/main` at all when `landed` is undefined.
   */
  function checkout({ landed }: { landed: string | undefined }): string {
    const cwd = join(root, "checkout");
    mkdirSync(join(cwd, "src", "store"), { recursive: true });
    cpSync(join(TREE, MIGRATIONS_DIR), join(cwd, MIGRATIONS_DIR), { recursive: true });
    gitInTemp({ args: ["init", "--quiet", "--initial-branch", "main"], cwd });
    gitInTemp({ args: ["config", "user.email", "proof@example.invalid"], cwd });
    gitInTemp({ args: ["config", "user.name", "proof"], cwd });
    if (landed !== undefined) {
      writeFileSync(
        join(cwd, GUARD_PHASE_FINGERPRINT_PATH),
        `export const LANDED_GUARD_PHASE_FINGERPRINT = "${landed}";\n`,
      );
    }
    gitInTemp({ args: ["add", "."], cwd });
    gitInTemp({ args: ["commit", "--quiet", "--message", "the checkout"], cwd });
    if (landed !== undefined) {
      gitInTemp({ args: ["update-ref", "refs/remotes/origin/main", "HEAD"], cwd });
    }
    return cwd;
  }

  /** Run statements against the case's database. */
  async function run({ statements }: { statements: readonly string[] }): Promise<void> {
    const sql = postgres(database.storeUrl, { max: 1, onnotice: () => {} });
    try {
      for (const statement of statements) {
        await sql.unsafe(statement);
      }
    } finally {
      await sql.end({ timeout: 5 });
    }
  }

  /** Leave the store as that landing did: no receipt, and none of the 21 Queue notify triggers. */
  async function guardPhaseBehind(): Promise<void> {
    await run({
      statements: [
        `delete from public.store_guard_phase where phase = '${GUARD_PHASE_RECEIPT_ID}'`,
        ...QUEUE_CHANGE_TRIGGERS.map((trigger) => `drop trigger ${trigger.name} on public.${trigger.table}`),
      ],
    });
  }

  /** The receipt, how many Queue notify triggers fire always, and how many migrations are recorded. */
  async function state(): Promise<{ receipt: string | undefined; queueTriggers: number; recorded: number }> {
    const sql = postgres(database.storeUrl, { max: 1, onnotice: () => {} });
    try {
      const receipt = await sql<{ fingerprint: string }[]>`select fingerprint from public.store_guard_phase`;
      const names = QUEUE_CHANGE_TRIGGERS.map((trigger) => trigger.name);
      const [queue] = await sql<{ n: number }[]>`
        select count(*)::int as n from pg_trigger where tgname = any(${names}) and tgenabled = 'A'`;
      const [recorded] = await sql<{ n: number }[]>`select count(*)::int as n from drizzle.__drizzle_migrations`;
      return { queueTriggers: queue!.n, receipt: receipt[0]?.fingerprint, recorded: recorded!.n };
    } finally {
      await sql.end({ timeout: 5 });
    }
  }

  /** Open the store through the door, as every verb does; the refusal's lines when it refuses. */
  async function open({
    cwd,
    catchUp,
    env = {},
  }: {
    cwd: string;
    catchUp?: boolean;
    env?: Record<string, string>;
  }): Promise<readonly string[]> {
    const opened = await connectStore({
      cwd,
      env: { [STORE_URL_ENV]: database.storeUrl, ...env },
      home,
      ...(catchUp === undefined ? {} : { catchUp }),
    });
    if (opened.isErr()) {
      return storeErrorLines({ error: opened.error });
    }
    await opened.value.close();
    return [];
  }

  it("verifies a freshly migrated store clean, receipt and every declared trigger included", async () => {
    const report = unwrap(await verifyStore({ cwd: TREE, url: database.storeUrl }));
    expect(report.findings).toEqual([]);
    expect(declaredGuardTriggers().length).toBeGreaterThan(QUEUE_CHANGE_TRIGGERS.length);
    expect(await state()).toEqual({
      queueTriggers: QUEUE_CHANGE_TRIGGERS.length,
      receipt: CODE,
      recorded: expect.any(Number),
    });
  }, 60_000);

  it("names that store in store verify — no receipt, and each of the 21 notify triggers — while the journal reads current", async () => {
    await guardPhaseBehind();
    const report = unwrap(await verifyStore({ cwd: TREE, url: database.storeUrl }));
    expect(report.state.kind).toBe("current");
    expect(report.findings.map((finding) => finding.kind)).toEqual([
      "guard",
      ...QUEUE_CHANGE_TRIGGERS.map(() => "trigger"),
    ]);
    expect(report.findings[1]!.message).toBe(
      `trigger "${QUEUE_CHANGE_TRIGGERS[0]!.name}" on "${QUEUE_CHANGE_TRIGGERS[0]!.table}" is declared and absent; \`slopweaver store push\` installs it`,
    );
  }, 60_000);

  it("re-applies the guard phase at the door when origin/main declares this code's fingerprint, then reads clean", async () => {
    await guardPhaseBehind();
    const before = await state();
    expect(await open({ cwd: checkout({ landed: CODE }) })).toEqual([]);
    expect(await state()).toEqual({
      queueTriggers: QUEUE_CHANGE_TRIGGERS.length,
      receipt: CODE,
      recorded: before.recorded,
    });
    expect(unwrap(await verifyStore({ cwd: TREE, url: database.storeUrl })).findings).toEqual([]);
  }, 60_000);

  it("opens unchanged, never refusing, when origin/main declares another guard phase", async () => {
    await guardPhaseBehind();
    expect(await open({ cwd: checkout({ landed: OTHER }) })).toEqual([]);
    expect(await state()).toEqual({ queueTriggers: 0, receipt: undefined, recorded: expect.any(Number) });
  }, 60_000);

  it("opens unchanged when the checkout has no origin/main to read, and fetches nothing to find one", async () => {
    await guardPhaseBehind();
    expect(await open({ cwd: checkout({ landed: undefined }) })).toEqual([]);
    expect(await state()).toEqual({ queueTriggers: 0, receipt: undefined, recorded: expect.any(Number) });
  }, 60_000);

  it("opens unchanged on a partial clone missing the fingerprint's blob, never lazily fetching it from the remote", async () => {
    await guardPhaseBehind();
    const remote = checkout({ landed: CODE });
    gitInTemp({ args: ["config", "uploadpack.allowFilter", "true"], cwd: remote });
    gitInTemp({ args: ["config", "uploadpack.allowAnySHA1InWant", "true"], cwd: remote });
    const cwd = join(root, "partial");
    gitInTemp({
      args: ["clone", "--quiet", "--filter=blob:none", "--no-checkout", `file://${remote}`, cwd],
      cwd: root,
    });
    cpSync(join(TREE, MIGRATIONS_DIR), join(cwd, MIGRATIONS_DIR), { recursive: true });
    const missing = gitInTemp({ args: ["rev-list", "--objects", "--missing=print", "origin/main"], cwd });
    expect(missing.split("\n").filter((line) => line.startsWith("?")).length).toBeGreaterThan(0);
    expect(await open({ cwd })).toEqual([]);
    expect(await state()).toEqual({ queueTriggers: 0, receipt: undefined, recorded: expect.any(Number) });
    // The remote would have served the matching fingerprint: an ordinary read, lazy fetching on, gets it.
    expect(gitInTemp({ args: ["show", `origin/main:${GUARD_PHASE_FINGERPRINT_PATH}`], cwd })).toContain(CODE);
  }, 60_000);

  it("opens unchanged on a dry run, and with the stale-store hatch open", async () => {
    await guardPhaseBehind();
    const cwd = checkout({ landed: CODE });
    expect(await open({ catchUp: false, cwd })).toEqual([]);
    expect(await open({ cwd, env: { [ALLOW_STALE_STORE_ENV]: "1" } })).toEqual([]);
    expect(await state()).toEqual({ queueTriggers: 0, receipt: undefined, recorded: expect.any(Number) });
  }, 60_000);

  it("opens when the re-apply fails part way, leaving no receipt rather than an old one, and tries once per open", async () => {
    // A guard statement names `public.steer_measurement`; moved aside, the phase fails on it and removes the receipt.
    await run({ statements: ["alter table public.steer_measurement rename to steer_measurement_moved"] });
    const before = await state();
    expect(before.receipt).toBe(CODE);
    const cwd = checkout({ landed: CODE });
    expect(await open({ cwd })).toEqual([]);
    expect(await state()).toEqual({
      queueTriggers: QUEUE_CHANGE_TRIGGERS.length,
      receipt: undefined,
      recorded: before.recorded,
    });
    expect(await open({ cwd })).toEqual([]);
    const report = unwrap(await verifyStore({ cwd: TREE, url: database.storeUrl }));
    expect(report.findings.map((finding) => finding.kind)).toContain("guard");
  }, 60_000);
});
