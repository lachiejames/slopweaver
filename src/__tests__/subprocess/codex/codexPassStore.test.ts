/**
 * Codex passes and their review attempts over a REAL store: the facts the in-memory ports cannot prove — the exact
 * bytes surviving a `bytea` round trip, the primary key refusing a second pass under one id, the attempt register's
 * generation insert deciding a real race, the legacy import filling NULL bytes and naming a row whose bytes differ
 * rather than overwriting it — and the SHIPPED `store import-fleet --only codex` then `codex artifact <id>` carrying
 * one legacy pass into the home cache.
 *
 * Each case runs over a throwaway migrated database (`../proofDatabase.ts`). REQUIRED in CI, where the subprocess job
 * names `STORE_PROOF_ADMIN_URL`; opt-in locally:
 *
 *   STORE_PROOF_ADMIN_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres \
 *     yarn vitest run --config config/vitest/subprocess.ts src/__tests__/subprocess/codex/codexPassStore.test.ts
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { runCodexLeg } from "../../../cli/commands/store/importCodexLeg.js";
import { passRecordText, storeCodexPassPort } from "../../../codex/passStorePort.js";
import { codexPassRowsOver } from "../../../codex/passStoreRows.js";
import { storeReviewAttemptPort } from "../../../codex/reviewAttemptStorePort.js";
import { reviewAttemptRowsOver } from "../../../codex/reviewAttemptStoreRows.js";
import type { CodexArtifactRecord } from "../../../codex/types.js";
import { ok, unwrap, unwrapErr } from "../../../lib/result.js";
import { openStore, type StoreClient } from "../../../store/client.js";
import { STORE_URL_ENV } from "../../../store/config.js";
import { projectCodexPass } from "../../../store/fleet/codexPass.js";
import { importCodexPasses } from "../../../store/fleet/codexPassImport.js";
import { CLEAR_SOURCE_GONE_STAMPS_SQL, SOURCE_GONE_KEY } from "../../../store/fleet/codexPassSourceGone.js";
import { codexReviewAttemptTable } from "../../../store/schema/codexReviewAttempt.js";
import { codexPassTable } from "../../../store/schema/runs.js";
import { accountSandboxChildEnv } from "../../accountHomeSandboxChild.js";
import { openProofTemplate, type ProofDatabase, type ProofTemplate, proofAdminUrl } from "../proofDatabase.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const BIN = join(repoRoot, "bin", "slopweaver");
const ADMIN_URL = proofAdminUrl();
const HOME = "/h/codex-pass-proof";
const NUL = String.fromCodePoint(0);

/** One pass id per case. A pass mints its id with `randomUUID`, and `codex_pass.id` is a `uuid` column. */
const ID = {
  back: "00000000-0000-4000-8000-0000000000b9",
  cli: "00000000-0000-4000-8000-0000000000c1",
  diverged: "00000000-0000-4000-8000-0000000000d1",
  fill: "00000000-0000-4000-8000-0000000000f1",
  fresh: "00000000-0000-4000-8000-0000000000a1",
  gone: "00000000-0000-4000-8000-000000000091",
  half: "00000000-0000-4000-8000-0000000000a2",
  nul: "00000000-0000-4000-8000-0000000000b1",
  sentinel: "00000000-0000-4000-8000-0000000000e7",
  twice: "00000000-0000-4000-8000-0000000000e1",
} as const;

/** One answered plan pass, distinguished by its id and its summary. */
const planRecord = ({ artifactId, summary }: { artifactId: string; summary: string }): CodexArtifactRecord => ({
  artifactId,
  attempts: [],
  bound: { conclusionWindowMs: 150, totalMs: 1000, warnAfterMs: 850 },
  createdAtIso: "2026-12-09T01:00:00.000Z",
  observedElapsedMs: 10,
  outcome: {
    answer: { blockers: [], bodyMarkdown: "", summary, verdict: "READY" },
    kind: "answered",
    rawFinalResponse: "{}",
  },
  repoRoot: "/w/repo",
  requestedApprovalPolicy: "never",
  requestedModel: "gpt-6-astra",
  requestedNetworkAccess: true,
  requestedReasoningEffort: "medium",
  requestedSandboxMode: "workspace-write",
  requestedWebSearch: true,
  requestedWritableRoots: [],
  schemaVersion: 1,
  scope: { mode: "plan", pass: "p2", promptBytes: 10, promptSha256: "c".repeat(64) },
  tree: {
    branch: "feature",
    dirtyBytes: 0,
    fingerprint: "d".repeat(64),
    headSha: "a".repeat(40),
    treeSha: "e".repeat(40),
  },
});

describe.skipIf(ADMIN_URL === undefined)("Codex passes over a real store", () => {
  // Built in the hooks, never at collection: `skipIf` still runs this body.
  let template: ProofTemplate;
  let database: ProofDatabase;
  let client: StoreClient;

  /** The production pass port, each operation on its own connection to this case's database. */
  const passPort = () =>
    storeCodexPassPort({
      seams: {
        connect: () => Promise.resolve(ok(codexPassRowsOver({ client: openStore({ url: database.storeUrl }) }))),
      },
    });

  /** The production attempt port over this case's database, with this test as a live claimant. */
  const attemptPort = () =>
    storeReviewAttemptPort({
      seams: {
        connect: () => Promise.resolve(ok(reviewAttemptRowsOver({ client: openStore({ url: database.storeUrl }) }))),
        identityOf: () => ({ running: true, start: "proof-start", zombie: false }),
        self: () => ({ pid: 4242, start: "proof-start" }),
      },
    });

  /** A legacy pass directory's row exactly as the import leg builds it. */
  const legacyRow = ({ record, artifact }: { record: CodexArtifactRecord; artifact: string }) => {
    const recordBytes = Buffer.from(passRecordText({ record }), "utf8");
    const { row } = unwrap(
      projectCodexPass({
        artifactText: artifact,
        id: record.artifactId,
        path: `/legacy/${record.artifactId}`,
        recordText: recordBytes.toString("utf8"),
      }),
    );
    return { ...row, artifactBytes: Buffer.from(artifact, "utf8"), recordBytes };
  };

  beforeAll(async () => {
    template = await openProofTemplate({ adminUrl: ADMIN_URL!, prefix: "codex_pass_proof" });
  }, 120_000);

  afterAll(async () => {
    await template.drop();
  });

  beforeEach(async () => {
    database = await template.open();
    client = openStore({ url: database.storeUrl });
  }, 60_000);

  afterEach(async () => {
    await client.close();
    await database.drop();
  });

  it("reads back exactly the record it published, NUL included, and the artifact beside it", async () => {
    const record = planRecord({ artifactId: ID.nul, summary: `matched ${NUL}s exactly` });
    unwrap(await passPort().publish({ home: HOME, record }));

    expect(unwrap(await passPort().read({ artifactId: ID.nul, home: HOME }))).toEqual(record);
    expect(unwrap(await passPort().readArtifact({ artifactId: ID.nul, home: HOME }))).toContain(
      "# Codex pass artifact — p2",
    );
    const [stored] = await client.db.select().from(codexPassTable).where(eq(codexPassTable.id, ID.nul));
    expect(stored!.recordBytes!.toString("utf8")).toBe(passRecordText({ record }));
  });

  it("answers no such pass for an id that is no UUID, rather than reading as a store that is down", async () => {
    expect(unwrap(await passPort().read({ artifactId: "not-a-pass-id", home: HOME }))).toBe(undefined);
    expect(unwrap(await passPort().readArtifact({ artifactId: "not-a-pass-id", home: HOME }))).toBe(undefined);
  });

  it("refuses a second pass under an id the store already holds, keeping the first", async () => {
    const first = planRecord({ artifactId: ID.twice, summary: "one" });
    unwrap(await passPort().publish({ home: HOME, record: first }));
    const second = await passPort().publish({
      home: HOME,
      record: planRecord({ artifactId: ID.twice, summary: "two" }),
    });

    expect(unwrapErr(second).code).toBe("CODEX_PASS_ID_TAKEN");
    expect(unwrap(await passPort().read({ artifactId: ID.twice, home: HOME }))).toEqual(first);
  });

  it("lets exactly one of two concurrent claims hold a slot", async () => {
    const key = { diffSha256: "f".repeat(64), propertyId: "proof-01" };
    const claims = await Promise.all(
      [0, 1].map(() =>
        attemptPort().claim({
          home: HOME,
          key,
          nowIso: "2026-12-09T01:00:00.000Z",
          requestedRetryOf: undefined,
          reviewer: "codex",
        }),
      ),
    );

    expect(claims.filter((claim) => claim.isOk()).length).toBe(1);
    expect(claims.filter((claim) => claim.isErr()).map((claim) => unwrapErr(claim).code)).toEqual(["ATTEMPT_RUNNING"]);
    const rows = await client.db
      .select({ generation: codexReviewAttemptTable.generation, slot: codexReviewAttemptTable.slot })
      .from(codexReviewAttemptTable)
      .where(eq(codexReviewAttemptTable.propertyId, key.propertyId));
    expect(rows).toEqual([{ generation: 0, slot: "initial" }]);
  });

  it("deletes nothing on a stale release once a later claim holds the reused generation", async () => {
    const key = { diffSha256: "f".repeat(64), propertyId: "proof-03" };
    const claim = () =>
      attemptPort().claim({
        home: HOME,
        key,
        nowIso: "2026-12-09T01:00:00.000Z",
        requestedRetryOf: undefined,
        reviewer: "codex",
      });
    const first = unwrap(await claim());
    unwrap(await first.settle({ atIso: "2026-12-09T01:01:00.000Z", attemptId: "stale", outcome: "release" }));
    unwrap(await claim());
    const stale = await first.settle({ atIso: "2026-12-09T01:02:00.000Z", attemptId: "stale", outcome: "release" });

    expect(unwrapErr(stale).code).toBe("ATTEMPT_CLAIM_LOST");
    const rows = await client.db
      .select({ generation: codexReviewAttemptTable.generation })
      .from(codexReviewAttemptTable)
      .where(eq(codexReviewAttemptTable.propertyId, key.propertyId));
    expect(rows).toEqual([{ generation: 0 }]);
  });

  it("reads a settled conclusive attempt back as concluded", async () => {
    const key = { diffSha256: "f".repeat(64), propertyId: "proof-02" };
    const held = unwrap(
      await attemptPort().claim({
        home: HOME,
        key,
        nowIso: "2026-12-09T01:00:00.000Z",
        requestedRetryOf: undefined,
        reviewer: "codex",
      }),
    );
    unwrap(await held.settle({ atIso: "2026-12-09T01:01:00.000Z", attemptId: "proof-pass", outcome: "conclusive" }));

    expect(unwrap(await attemptPort().readConcluded({ home: HOME, key }))).toEqual({
      attemptId: "proof-pass",
      reviewer: "codex",
    });
  });

  it("imports a legacy pass the store does not hold, byte for byte", async () => {
    const row = legacyRow({ artifact: "# legacy\n", record: planRecord({ artifactId: ID.fresh, summary: "x" }) });

    expect(unwrap(await importCodexPasses({ client, rows: [row] }))).toEqual({ diverged: [], filled: 0, written: 1 });
    expect(unwrap(await passPort().readArtifact({ artifactId: ID.fresh, home: HOME }))).toBe("# legacy\n");
  });

  it("fills the NULL bytes of a row imported before they were kept, and a rerun has nothing left to do", async () => {
    const row = legacyRow({ artifact: "# legacy\n", record: planRecord({ artifactId: ID.fill, summary: "x" }) });
    await client.db.insert(codexPassTable).values([{ ...row, artifactBytes: null, recordBytes: null }]);

    expect(unwrapErr(await passPort().read({ artifactId: ID.fill, home: HOME })).code).toBe(
      "CODEX_PASS_IMPORT_REQUIRED",
    );
    expect(unwrap(await importCodexPasses({ client, rows: [row] }))).toEqual({ diverged: [], filled: 1, written: 0 });
    expect(unwrap(await passPort().read({ artifactId: ID.fill, home: HOME }))!.artifactId).toBe(ID.fill);
    expect(unwrap(await importCodexPasses({ client, rows: [row] }))).toEqual({ diverged: [], filled: 0, written: 0 });
  });

  it("names a row holding artifact bytes alone as diverged, and keeps the artifact it holds", async () => {
    const row = legacyRow({ artifact: "# from the file\n", record: planRecord({ artifactId: ID.half, summary: "x" }) });
    const storedArtifact = Buffer.from("# stored\n", "utf8");
    await client.db.insert(codexPassTable).values([{ ...row, artifactBytes: storedArtifact, recordBytes: null }]);

    expect(unwrap(await importCodexPasses({ client, rows: [row] }))).toEqual({
      diverged: [{ columns: ["record bytes", "artifact bytes"], id: ID.half }],
      filled: 0,
      written: 0,
    });
    const [held] = await client.db
      .select({ artifactBytes: codexPassTable.artifactBytes })
      .from(codexPassTable)
      .where(eq(codexPassTable.id, ID.half));
    expect(Buffer.from(held!.artifactBytes!).toString("utf8")).toBe("# stored\n");
  });

  it("scans a published pass but never a record whose artifact was never published", async () => {
    const published = legacyRow({ artifact: "# done\n", record: planRecord({ artifactId: ID.fresh, summary: "x" }) });
    const unfinished = legacyRow({ artifact: "# half\n", record: planRecord({ artifactId: ID.half, summary: "y" }) });
    await client.db.insert(codexPassTable).values([published, { ...unfinished, artifactBytes: null }]);

    const scan = unwrap(await passPort().scan({ home: HOME }));
    expect([scan.records.map((record) => record.artifactId), scan.unreadable]).toEqual([[ID.fresh], 0]);
  });

  it("names a row whose stored bytes differ from the legacy files, and overwrites neither", async () => {
    const record = planRecord({ artifactId: ID.diverged, summary: "stored" });
    unwrap(await passPort().publish({ home: HOME, record }));
    const legacy = legacyRow({
      artifact: "# a different artifact\n",
      record: planRecord({ artifactId: ID.diverged, summary: "legacy" }),
    });

    expect(unwrap(await importCodexPasses({ client, rows: [legacy] }))).toEqual({
      diverged: [{ columns: ["record bytes", "artifact bytes"], id: ID.diverged }],
      filled: 0,
      written: 0,
    });
    expect(unwrap(await passPort().read({ artifactId: ID.diverged, home: HOME }))).toEqual(record);
  });

  it("counts a finished legacy pass whose record will not project as unreadable until it is fixed, then reads it", async () => {
    const tree = mkdtempSync(join(tmpdir(), "codex-sentinel-"));
    try {
      const dir = join(tree, ID.sentinel);
      mkdirSync(dir);
      writeFileSync(join(dir, "artifact.md"), "# a finished pass\n");
      writeFileSync(join(dir, "record.json"), "{ not json");

      const broken = await runCodexLeg({ client, expectRetired: undefined, home: HOME, orchestrationDir: tree });
      expect([broken.refused.length, broken.written]).toEqual([1, 1]);
      expect(unwrap(await passPort().scan({ home: HOME })).unreadable).toBe(1);
      expect(unwrapErr(await passPort().read({ artifactId: ID.sentinel, home: HOME })).code).toBe(
        "CODEX_PASS_RECORD_UNREADABLE",
      );
      const rerun = await runCodexLeg({ client, expectRetired: undefined, home: HOME, orchestrationDir: tree });
      expect([rerun.refused.length, rerun.written]).toEqual([1, 0]);
      expect(unwrap(await passPort().scan({ home: HOME })).unreadable).toBe(1);

      const record = planRecord({ artifactId: ID.sentinel, summary: "fixed" });
      writeFileSync(join(dir, "record.json"), passRecordText({ record }));
      const fixed = await runCodexLeg({ client, expectRetired: undefined, home: HOME, orchestrationDir: tree });
      expect([fixed.refused.length, fixed.written]).toEqual([0, 0]);
      const scan = unwrap(await passPort().scan({ home: HOME }));
      expect([scan.records.map((read) => read.artifactId), scan.unreadable]).toEqual([[ID.sentinel], 0]);
      expect(unwrap(await passPort().read({ artifactId: ID.sentinel, home: HOME }))).toEqual(record);
    } finally {
      rmSync(tree, { force: true, recursive: true });
    }
  });

  it("clears a sentinel once its legacy directory is removed, and a clean home reads no unreadable pass", async () => {
    const tree = mkdtempSync(join(tmpdir(), "codex-sentinel-"));
    try {
      const good = planRecord({ artifactId: ID.fresh, summary: "clean" });
      mkdirSync(join(tree, ID.fresh));
      writeFileSync(join(tree, ID.fresh, "artifact.md"), "# clean\n");
      writeFileSync(join(tree, ID.fresh, "record.json"), passRecordText({ record: good }));
      const clean = await runCodexLeg({ client, expectRetired: undefined, home: HOME, orchestrationDir: tree });
      expect([clean.refused.length, clean.written]).toEqual([0, 1]);
      expect(unwrap(await passPort().scan({ home: HOME })).unreadable).toBe(0);

      mkdirSync(join(tree, "renamed-by-hand"));
      writeFileSync(join(tree, "renamed-by-hand", "artifact.md"), "# finished, then renamed\n");
      writeFileSync(join(tree, "renamed-by-hand", "record.json"), passRecordText({ record: good }));
      await runCodexLeg({ client, expectRetired: undefined, home: HOME, orchestrationDir: tree });
      expect(unwrap(await passPort().scan({ home: HOME })).unreadable).toBe(1);

      rmSync(join(tree, "renamed-by-hand"), { force: true, recursive: true });
      const cleared = await runCodexLeg({ client, expectRetired: undefined, home: HOME, orchestrationDir: tree });
      expect(cleared.notes).toContain("1 unreadable sentinel row(s) cleared, their legacy directory fixed or gone");
      const scan = unwrap(await passPort().scan({ home: HOME }));
      expect([scan.records.map((read) => read.artifactId), scan.unreadable]).toEqual([[ID.fresh], 0]);
    } finally {
      rmSync(tree, { force: true, recursive: true });
    }
  });

  it("keeps another home's sentinel when one home's import clears its own, so a store two homes share still refuses", async () => {
    const homeA = "/h/codex-pass-proof-a";
    const homeB = "/h/codex-pass-proof-b";
    const treeA = mkdtempSync(join(tmpdir(), "codex-sentinel-a-"));
    const treeB = mkdtempSync(join(tmpdir(), "codex-sentinel-b-"));
    try {
      mkdirSync(join(treeB, "renamed-by-hand"));
      writeFileSync(join(treeB, "renamed-by-hand", "artifact.md"), "# finished, then renamed\n");
      writeFileSync(join(treeB, "renamed-by-hand", "record.json"), "{ not json");
      await runCodexLeg({ client, expectRetired: undefined, home: homeB, orchestrationDir: treeB });
      expect(unwrap(await passPort().scan({ home: homeA })).unreadable).toBe(1);

      const fromA = await runCodexLeg({ client, expectRetired: undefined, home: homeA, orchestrationDir: treeA });
      expect(fromA.notes).toBeUndefined();
      expect(unwrap(await passPort().scan({ home: homeA })).unreadable).toBe(1);

      rmSync(join(treeB, "renamed-by-hand"), { force: true, recursive: true });
      const fromB = await runCodexLeg({ client, expectRetired: undefined, home: homeB, orchestrationDir: treeB });
      expect(fromB.notes).toEqual(["1 unreadable sentinel row(s) cleared, their legacy directory fixed or gone"]);
      expect(unwrap(await passPort().scan({ home: homeA })).unreadable).toBe(0);
    } finally {
      rmSync(treeA, { force: true, recursive: true });
      rmSync(treeB, { force: true, recursive: true });
    }
  });

  it("refuses the scan on a byte-less row whose directory is gone until the import retires it, filling the one still present", async () => {
    const tree = mkdtempSync(join(tmpdir(), "codex-gone-"));
    try {
      const gone = legacyRow({ artifact: "# gone\n", record: planRecord({ artifactId: ID.gone, summary: "gone" }) });
      const kept = planRecord({ artifactId: ID.back, summary: "kept" });
      const present = legacyRow({ artifact: "# kept\n", record: kept });
      await client.db.insert(codexPassTable).values([
        { ...gone, artifactBytes: null, recordBytes: null },
        { ...present, artifactBytes: null, recordBytes: null },
      ]);
      mkdirSync(join(tree, ID.back));
      writeFileSync(join(tree, ID.back, "artifact.md"), "# kept\n");
      writeFileSync(join(tree, ID.back, "record.json"), passRecordText({ record: kept }));

      expect(unwrapErr(await passPort().scan({ home: HOME })).code).toBe("CODEX_PASS_IMPORT_REQUIRED");
      expect(unwrapErr(await passPort().read({ artifactId: ID.back, home: HOME })).code).toBe(
        "CODEX_PASS_IMPORT_REQUIRED",
      );

      const imported = await runCodexLeg({ client, expectRetired: 1, home: HOME, orchestrationDir: tree });
      expect([imported.refused, imported.notes]).toEqual([
        [],
        [
          "1 pass(es) stored without exact bytes, or as an unreadable sentinel, filled from their files",
          "1 byte-less pass row(s) whose state:orchestration/ directory is gone retired as source-gone; every scan skips them, as main never counted a removed directory",
        ],
      ]);
      const scan = unwrap(await passPort().scan({ home: HOME }));
      expect([scan.records.map((read) => read.artifactId), scan.unreadable]).toEqual([[ID.back], 0]);
      const read = unwrapErr(await passPort().read({ artifactId: ID.gone, home: HOME }));
      expect([read.code, read.message.includes("import-fleet")]).toEqual(["CODEX_PASS_SOURCE_GONE", false]);
      const [stamped] = await client.db
        .select({ record: codexPassTable.record })
        .from(codexPassTable)
        .where(eq(codexPassTable.id, ID.gone));
      expect((stamped!.record as { sourceGone: { home: string } }).sourceGone.home).toBe(HOME);

      const rerun = await runCodexLeg({ client, expectRetired: undefined, home: HOME, orchestrationDir: tree });
      expect([rerun.refused, rerun.notes]).toEqual([[], undefined]);
    } finally {
      rmSync(tree, { force: true, recursive: true });
    }
  });

  it("un-retires a source-gone row once its directory comes back, filling it and dropping the stamp", async () => {
    const tree = mkdtempSync(join(tmpdir(), "codex-gone-"));
    try {
      const record = planRecord({ artifactId: ID.gone, summary: "returned" });
      const row = legacyRow({ artifact: "# returned\n", record });
      await client.db.insert(codexPassTable).values([{ ...row, artifactBytes: null, recordBytes: null }]);
      await runCodexLeg({ client, expectRetired: 1, home: HOME, orchestrationDir: tree });
      expect(unwrapErr(await passPort().read({ artifactId: ID.gone, home: HOME })).code).toBe("CODEX_PASS_SOURCE_GONE");

      mkdirSync(join(tree, ID.gone));
      writeFileSync(join(tree, ID.gone, "artifact.md"), "# returned\n");
      writeFileSync(join(tree, ID.gone, "record.json"), passRecordText({ record }));
      const refilled = await runCodexLeg({ client, expectRetired: 0, home: HOME, orchestrationDir: tree });
      expect([refilled.refused, refilled.notes]).toEqual([
        [],
        ["1 pass(es) stored without exact bytes, or as an unreadable sentinel, filled from their files"],
      ]);
      expect(unwrap(await passPort().read({ artifactId: ID.gone, home: HOME }))).toEqual(record);
      const [after] = await client.db
        .select({ record: codexPassTable.record })
        .from(codexPassTable)
        .where(eq(codexPassTable.id, ID.gone));
      expect(Object.keys(after!.record as object)).not.toContain(SOURCE_GONE_KEY);
    } finally {
      rmSync(tree, { force: true, recursive: true });
    }
  });

  it("puts the store back as it was before any retirement with the one clear-every-stamp statement", async () => {
    const tree = mkdtempSync(join(tmpdir(), "codex-gone-"));
    try {
      const gone = legacyRow({ artifact: "# gone\n", record: planRecord({ artifactId: ID.gone, summary: "gone" }) });
      await client.db.insert(codexPassTable).values([{ ...gone, artifactBytes: null, recordBytes: null }]);
      await runCodexLeg({ client, expectRetired: 1, home: HOME, orchestrationDir: tree });
      expect(unwrap(await passPort().scan({ home: HOME })).records).toEqual([]);

      await client.db.execute(sql.raw(CLEAR_SOURCE_GONE_STAMPS_SQL));
      const [cleared] = await client.db
        .select({ record: codexPassTable.record })
        .from(codexPassTable)
        .where(eq(codexPassTable.id, ID.gone));
      expect(Object.keys(cleared!.record as object)).not.toContain(SOURCE_GONE_KEY);
      expect(unwrapErr(await passPort().scan({ home: HOME })).code).toBe("CODEX_PASS_IMPORT_REQUIRED");
    } finally {
      rmSync(tree, { force: true, recursive: true });
    }
  });

  it("retires nothing when the expected count is wrong, naming both numbers", async () => {
    const tree = mkdtempSync(join(tmpdir(), "codex-gone-"));
    try {
      const gone = legacyRow({ artifact: "# gone\n", record: planRecord({ artifactId: ID.gone, summary: "gone" }) });
      const back = legacyRow({ artifact: "# back\n", record: planRecord({ artifactId: ID.back, summary: "back" }) });
      await client.db.insert(codexPassTable).values([
        { ...gone, artifactBytes: null, recordBytes: null },
        { ...back, artifactBytes: null, recordBytes: null },
      ]);

      const wrong = await runCodexLeg({ client, expectRetired: 1, home: HOME, orchestrationDir: tree });
      expect(wrong.refused.map((refusal) => refusal.message)).toEqual([
        expect.stringContaining(
          "--expect-retired 1, but 2 byte-less pass row(s) have no legacy directory; nothing was retired",
        ),
      ]);
      expect(unwrapErr(await passPort().scan({ home: HOME })).code).toBe("CODEX_PASS_IMPORT_REQUIRED");

      const right = await runCodexLeg({ client, expectRetired: 2, home: HOME, orchestrationDir: tree });
      expect(right.refused).toEqual([]);
      expect(unwrap(await passPort().scan({ home: HOME })).records).toEqual([]);
    } finally {
      rmSync(tree, { force: true, recursive: true });
    }
  });

  it("carries a legacy pass through the shipped import into the cache, writing nothing under the legacy tree", () => {
    const home = mkdtempSync(join(tmpdir(), "codex-pass-cli-"));
    const cache = mkdtempSync(join(tmpdir(), "codex-pass-cache-"));
    try {
      const record = planRecord({ artifactId: ID.cli, summary: "imported" });
      const legacyDir = join(home, "orchestration", ID.cli);
      mkdirSync(legacyDir, { recursive: true });
      writeFileSync(join(legacyDir, "record.json"), passRecordText({ record }));
      writeFileSync(join(legacyDir, "artifact.md"), "# the legacy artifact\n");
      const env = {
        ...accountSandboxChildEnv(),
        HOME: process.env["HOME"]!,
        PATH: process.env["PATH"]!,
        SLOPWEAVER_CACHE_HOME: cache,
        SLOPWEAVER_CLI_DIR: repoRoot,
        SLOPWEAVER_HOME: home,
        TMPDIR: process.env["TMPDIR"]!,
        [STORE_URL_ENV]: database.storeUrl,
      };

      const imported = spawnSync(BIN, ["store", "import-fleet", "--only", "codex", "--home", home], {
        encoding: "utf8",
        env,
      });
      expect(imported.status).toBe(0);

      const materialised = spawnSync(BIN, ["codex", "artifact", ID.cli, "--home", home], {
        encoding: "utf8",
        env,
      });
      expect(materialised.status).toBe(0);
      const path = materialised.stdout.trim();
      expect(path.startsWith(cache)).toBe(true);
      expect(readFileSync(path, "utf8")).toBe("# the legacy artifact\n");
      expect(existsSync(join(home, "orchestration", ID.cli, "record.json"))).toBe(true);
      expect(existsSync(join(home, "orchestration", "codex-artifacts"))).toBe(false);
    } finally {
      rmSync(home, { force: true, recursive: true });
      rmSync(cache, { force: true, recursive: true });
    }
  }, 60_000);
});
