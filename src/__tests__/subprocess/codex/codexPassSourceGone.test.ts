/**
 * The legacy Codex import RETIRING a byte-less `codex_pass` row whose `state:orchestration/<id>/` directory is gone
 * (`src/store/fleet/codexPassSourceGone.ts`), over a REAL store: the facts the in-memory port cannot prove — the
 * stamp written only on a row with both byte columns NULL and no UUID directory, the scan skipping exactly that
 * stamp, a later fill dropping it, the expected count refusing before any write, and the one clear statement putting
 * the store back.
 *
 * Before this, the store-backed scan refused WHOLE on the first such row, naming an import that had no source to fill
 * it. No test of that scan seeded a byte-less row whose directory was gone, which is why the first case starts there.
 *
 * Each case runs over a throwaway migrated database (`../proofDatabase.ts`). REQUIRED in CI, where the subprocess job
 * names `STORE_PROOF_ADMIN_URL`; opt-in locally:
 *
 *   STORE_PROOF_ADMIN_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres \
 *     yarn vitest run --config config/vitest/subprocess.ts src/__tests__/subprocess/codex/codexPassSourceGone.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { runCodexLeg } from "../../../cli/commands/store/importCodexLeg.js";
import { passRecordText, storeCodexPassPort } from "../../../codex/passStorePort.js";
import { codexPassRowsOver } from "../../../codex/passStoreRows.js";
import type { CodexArtifactRecord } from "../../../codex/types.js";
import { ok, type Result, unwrap, unwrapErr } from "../../../lib/result.js";
import { openStore, type StoreClient } from "../../../store/client.js";
import type { StoreError } from "../../../store/errors.js";
import { projectCodexPass } from "../../../store/fleet/codexPass.js";
import { retireSourceGone, type SourceGoneRetirement } from "../../../store/fleet/codexPassImport.js";
import { CLEAR_SOURCE_GONE_STAMPS_SQL, SOURCE_GONE_KEY } from "../../../store/fleet/codexPassSourceGone.js";
import { codexPassTable } from "../../../store/schema/runs.js";
import { openProofTemplate, type ProofDatabase, type ProofTemplate, proofAdminUrl } from "../proofDatabase.js";

const ADMIN_URL = proofAdminUrl();
const HOME = "/h/codex-source-gone-proof";
const RETIRED_NOTE =
  "1 byte-less pass row(s) whose state:orchestration/ directory is gone retired as source-gone; every scan skips them, as main never counted a removed directory";
const FILLED_NOTE = "1 pass(es) stored without exact bytes, or as an unreadable sentinel, filled from their files";
const RETIRE_ONLY_NOTE =
  "--expect-retired made this run retire-only: it filled nothing, which a run without the flag does";

/** Pass ids: two whose directory is gone, one whose directory is (or comes back) present. */
const ID = {
  also: "00000000-0000-4000-8000-000000000092",
  back: "00000000-0000-4000-8000-0000000000b9",
  gone: "00000000-0000-4000-8000-000000000091",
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

/** A legacy pass's row exactly as the import leg builds it, bytes included. */
const legacyRow = ({ artifactId, summary }: { artifactId: string; summary: string }) => {
  const record = planRecord({ artifactId, summary });
  const recordBytes = Buffer.from(passRecordText({ record }), "utf8");
  const { row } = unwrap(
    projectCodexPass({
      artifactText: `# ${summary}\n`,
      id: artifactId,
      path: `/legacy/${artifactId}`,
      recordText: recordBytes.toString("utf8"),
    }),
  );
  return { ...row, artifactBytes: Buffer.from(`# ${summary}\n`, "utf8"), recordBytes };
};

/** The same row as a pre-bytes projection left it: both byte columns NULL. */
const bytelessRow = ({ artifactId, summary }: { artifactId: string; summary: string }) => ({
  ...legacyRow({ artifactId, summary }),
  artifactBytes: null,
  recordBytes: null,
});

/** Write a finished legacy pass directory for one id. */
const writePassDir = ({ tree, artifactId, summary }: { tree: string; artifactId: string; summary: string }) => {
  mkdirSync(join(tree, artifactId));
  writeFileSync(join(tree, artifactId, "artifact.md"), `# ${summary}\n`);
  writeFileSync(join(tree, artifactId, "record.json"), passRecordText({ record: planRecord({ artifactId, summary }) }));
};

describe.skipIf(ADMIN_URL === undefined)(
  "retiring Codex passes whose legacy directory is gone, over a real store",
  () => {
    // Built in the hooks, never at collection: `skipIf` still runs this body.
    let template: ProofTemplate;
    let database: ProofDatabase;
    let client: StoreClient;
    let tree: string;

    /** The production pass port, each operation on its own connection to this case's database. */
    const passPort = () =>
      storeCodexPassPort({
        seams: {
          connect: () => Promise.resolve(ok(codexPassRowsOver({ client: openStore({ url: database.storeUrl }) }))),
        },
      });

    /** The source-gone stamp a row's `record` carries, or `undefined`. */
    const stampOf = async ({ artifactId }: { artifactId: string }): Promise<unknown> => {
      const [row] = await client.db
        .select({ record: codexPassTable.record })
        .from(codexPassTable)
        .where(eq(codexPassTable.id, artifactId));
      return row!.record[SOURCE_GONE_KEY];
    };

    /** The import leg over this case's tree. */
    const importLeg = ({ expectRetired }: { expectRetired: number | undefined }) =>
      runCodexLeg({ client, expectRetired, home: HOME, orchestrationDir: tree });

    beforeAll(async () => {
      template = await openProofTemplate({ adminUrl: ADMIN_URL!, prefix: "codex_source_gone_proof" });
    }, 120_000);

    afterAll(async () => {
      await template.drop();
    });

    beforeEach(async () => {
      database = await template.open();
      client = openStore({ url: database.storeUrl });
      tree = mkdtempSync(join(tmpdir(), "codex-gone-"));
    }, 60_000);

    afterEach(async () => {
      rmSync(tree, { force: true, recursive: true });
      await client.close();
      await database.drop();
    });

    it("refuses the scan on a byte-less row whose directory is gone until the import retires it, filling the one still present", async () => {
      await client.db
        .insert(codexPassTable)
        .values([
          bytelessRow({ artifactId: ID.gone, summary: "gone" }),
          bytelessRow({ artifactId: ID.back, summary: "kept" }),
        ]);
      writePassDir({ artifactId: ID.back, summary: "kept", tree });

      expect(unwrapErr(await passPort().scan({ home: HOME })).code).toBe("CODEX_PASS_IMPORT_REQUIRED");
      expect(unwrapErr(await passPort().read({ artifactId: ID.back, home: HOME })).code).toBe(
        "CODEX_PASS_IMPORT_REQUIRED",
      );

      const imported = await importLeg({ expectRetired: undefined });
      expect([imported.refused, imported.notes]).toEqual([[], [FILLED_NOTE, RETIRED_NOTE]]);
      const scan = unwrap(await passPort().scan({ home: HOME }));
      expect([scan.records.map((read) => read.artifactId), scan.unreadable]).toEqual([[ID.back], 0]);
      const read = unwrapErr(await passPort().read({ artifactId: ID.gone, home: HOME }));
      expect([read.code, read.message.includes("import-fleet")]).toEqual(["CODEX_PASS_SOURCE_GONE", false]);
      expect(((await stampOf({ artifactId: ID.gone })) as { home: string }).home).toBe(HOME);

      const rerun = await importLeg({ expectRetired: undefined });
      expect([rerun.refused, rerun.notes]).toEqual([[], undefined]);
    });

    it("un-retires a source-gone row once its directory comes back, filling it and dropping the stamp", async () => {
      await client.db.insert(codexPassTable).values([bytelessRow({ artifactId: ID.gone, summary: "returned" })]);
      await importLeg({ expectRetired: 1 });
      expect(unwrapErr(await passPort().read({ artifactId: ID.gone, home: HOME })).code).toBe("CODEX_PASS_SOURCE_GONE");

      writePassDir({ artifactId: ID.gone, summary: "returned", tree });
      const refilled = await importLeg({ expectRetired: undefined });
      expect([refilled.refused, refilled.notes]).toEqual([[], [FILLED_NOTE]]);
      const record = planRecord({ artifactId: ID.gone, summary: "returned" });
      expect(unwrap(await passPort().read({ artifactId: ID.gone, home: HOME }))).toEqual(record);
      expect(await stampOf({ artifactId: ID.gone })).toBe(undefined);
    });

    it("puts the store back as it was before any retirement with the one clear-every-stamp statement", async () => {
      await client.db.insert(codexPassTable).values([bytelessRow({ artifactId: ID.gone, summary: "gone" })]);
      await importLeg({ expectRetired: 1 });
      expect(unwrap(await passPort().scan({ home: HOME })).records).toEqual([]);

      await client.db.execute(sql.raw(CLEAR_SOURCE_GONE_STAMPS_SQL));
      expect(await stampOf({ artifactId: ID.gone })).toBe(undefined);
      expect(unwrapErr(await passPort().scan({ home: HOME })).code).toBe("CODEX_PASS_IMPORT_REQUIRED");
    });

    it("never retires a row whose UUID directory is present but unfinished, nor lets a scratch sibling protect one", async () => {
      await client.db
        .insert(codexPassTable)
        .values([
          bytelessRow({ artifactId: ID.back, summary: "bare" }),
          bytelessRow({ artifactId: ID.gone, summary: "gone" }),
        ]);
      mkdirSync(join(tree, ID.back));
      mkdirSync(join(tree, `${ID.gone}.scratch`));

      expect((await importLeg({ expectRetired: 1 })).refused).toEqual([]);
      expect(unwrapErr(await passPort().read({ artifactId: ID.back, home: HOME })).code).toBe(
        "CODEX_PASS_IMPORT_REQUIRED",
      );
      expect(unwrapErr(await passPort().read({ artifactId: ID.gone, home: HOME })).code).toBe("CODEX_PASS_SOURCE_GONE");
    });

    it("ignores a source-gone stamp on a row that holds bytes, so no evidence is ever hidden by one", async () => {
      const held = legacyRow({ artifactId: ID.back, summary: "held" });
      const half = legacyRow({ artifactId: ID.gone, summary: "half" });
      const stamp = { [SOURCE_GONE_KEY]: { home: HOME, judgedAtIso: "2026-12-09T00:00:00.000Z" } };
      await client.db.insert(codexPassTable).values([
        { ...held, record: { ...held.record, ...stamp } },
        { ...half, record: { ...half.record, ...stamp }, recordBytes: null },
      ]);

      expect(unwrapErr(await passPort().scan({ home: HOME })).message).toContain(ID.gone);
      const record = planRecord({ artifactId: ID.back, summary: "held" });
      expect(unwrap(await passPort().read({ artifactId: ID.back, home: HOME }))).toEqual(record);
      expect(unwrapErr(await passPort().read({ artifactId: ID.gone, home: HOME })).code).toBe(
        "CODEX_PASS_IMPORT_REQUIRED",
      );
    });

    it("retires nothing when the expected count is wrong, naming both numbers", async () => {
      await client.db
        .insert(codexPassTable)
        .values([
          bytelessRow({ artifactId: ID.gone, summary: "gone" }),
          bytelessRow({ artifactId: ID.back, summary: "back" }),
        ]);

      const wrong = await importLeg({ expectRetired: 1 });
      expect(wrong.refused.map((refusal) => refusal.message)).toEqual([
        expect.stringContaining(
          "--expect-retired 1, but 2 byte-less pass row(s) have no legacy directory; nothing was written",
        ),
      ]);
      expect(await stampOf({ artifactId: ID.gone })).toBe(undefined);
      expect(unwrapErr(await passPort().scan({ home: HOME })).code).toBe("CODEX_PASS_IMPORT_REQUIRED");

      expect((await importLeg({ expectRetired: 2 })).refused).toEqual([]);
      expect(unwrap(await passPort().scan({ home: HOME })).records).toEqual([]);
    });

    it("writes nothing at all on a wrong expected count, not even the fill of a directory that is present", async () => {
      await client.db
        .insert(codexPassTable)
        .values([
          bytelessRow({ artifactId: ID.back, summary: "kept" }),
          bytelessRow({ artifactId: ID.gone, summary: "gone" }),
          bytelessRow({ artifactId: ID.also, summary: "also" }),
        ]);
      writePassDir({ artifactId: ID.back, summary: "kept", tree });

      const wrong = await importLeg({ expectRetired: 1 });
      expect(unwrapErr(await passPort().read({ artifactId: ID.back, home: HOME })).code).toBe(
        "CODEX_PASS_IMPORT_REQUIRED",
      );
      expect([wrong.written, wrong.refused.map((refusal) => refusal.message)]).toEqual([
        0,
        [
          expect.stringContaining(
            "--expect-retired 1, but 2 byte-less pass row(s) have no legacy directory; nothing was written",
          ),
        ],
      ]);
      expect([await stampOf({ artifactId: ID.gone }), await stampOf({ artifactId: ID.also })]).toEqual([
        undefined,
        undefined,
      ]);
    });

    it("only retires on a run given the expected count: it stamps exactly the counted set and fills nothing", async () => {
      await client.db
        .insert(codexPassTable)
        .values([
          bytelessRow({ artifactId: ID.gone, summary: "gone" }),
          bytelessRow({ artifactId: ID.back, summary: "kept" }),
        ]);
      writePassDir({ artifactId: ID.back, summary: "kept", tree });

      const retireOnly = await importLeg({ expectRetired: 1 });
      expect(unwrapErr(await passPort().read({ artifactId: ID.back, home: HOME })).code).toBe(
        "CODEX_PASS_IMPORT_REQUIRED",
      );
      expect([retireOnly.refused, retireOnly.notes]).toEqual([[], [RETIRED_NOTE, RETIRE_ONLY_NOTE]]);
      expect(unwrapErr(await passPort().read({ artifactId: ID.gone, home: HOME })).code).toBe("CODEX_PASS_SOURCE_GONE");

      const filled = await importLeg({ expectRetired: undefined });
      expect([filled.refused, filled.notes]).toEqual([[], [FILLED_NOTE]]);
      expect(unwrap(await passPort().scan({ home: HOME })).records.map((read) => read.artifactId)).toEqual([ID.back]);
    });

    it("counts only a stamp in the import's own shape, and a fill strips a source record's same-named key", async () => {
      // The record's own top-level key of the same name, which no import wrote: present directory, so never retired.
      const foreign = { ...planRecord({ artifactId: ID.back, summary: "kept" }), [SOURCE_GONE_KEY]: false };
      const held = bytelessRow({ artifactId: ID.back, summary: "kept" });
      const malformed = bytelessRow({ artifactId: ID.gone, summary: "gone" });
      await client.db.insert(codexPassTable).values([
        { ...held, record: { ...held.record, [SOURCE_GONE_KEY]: false } },
        { ...malformed, record: { ...malformed.record, [SOURCE_GONE_KEY]: { home: HOME } } },
      ]);
      mkdirSync(join(tree, ID.back));
      writeFileSync(join(tree, ID.back, "artifact.md"), "# kept\n");
      writeFileSync(join(tree, ID.back, "record.json"), passRecordText({ record: foreign }));

      expect(unwrapErr(await passPort().scan({ home: HOME })).code).toBe("CODEX_PASS_IMPORT_REQUIRED");
      expect(unwrapErr(await passPort().read({ artifactId: ID.back, home: HOME })).code).toBe(
        "CODEX_PASS_IMPORT_REQUIRED",
      );
      expect(unwrapErr(await passPort().read({ artifactId: ID.gone, home: HOME })).code).toBe(
        "CODEX_PASS_IMPORT_REQUIRED",
      );

      const imported = await importLeg({ expectRetired: undefined });
      expect([imported.refused, imported.notes]).toEqual([[], [FILLED_NOTE, RETIRED_NOTE]]);
      expect(await stampOf({ artifactId: ID.back })).toBe(undefined);
      const stamp = (await stampOf({ artifactId: ID.gone })) as { home: string; judgedAtIso: string };
      expect([Object.keys(stamp).toSorted(), stamp.home]).toEqual([["home", "judgedAtIso"], HOME]);
      expect(unwrap(await passPort().scan({ home: HOME })).records.map((read) => read.artifactId)).toEqual([ID.back]);
    });

    it("stamps nothing when another import fills a counted row while the retirement waits on it", async () => {
      await client.db.insert(codexPassTable).values([bytelessRow({ artifactId: ID.gone, summary: "gone" })]);
      const filled = legacyRow({ artifactId: ID.gone, summary: "gone" });
      const filler = openStore({ url: database.storeUrl });
      const watcher = openStore({ url: database.storeUrl });
      try {
        const retirements: Promise<Result<SourceGoneRetirement, StoreError>>[] = [];
        await filler.db.transaction(async (tx) => {
          await tx
            .update(codexPassTable)
            .set({ artifactBytes: filled.artifactBytes, recordBytes: filled.recordBytes })
            .where(eq(codexPassTable.id, ID.gone));
          // Counted from a snapshot that cannot see the uncommitted fill, then blocked on its row lock.
          retirements.push(
            retireSourceGone({ client, expected: 1, home: HOME, judgedAtIso: "2026-12-10T00:00:00.000Z", present: [] }),
          );
          await untilBlockedOnALock({ watcher });
        });
        const retired = unwrapErr(await retirements[0]!);
        expect([retired.code, retired.message.includes("could not serialize")]).toEqual(["STORE_QUERY_FAILED", true]);
        expect(await stampOf({ artifactId: ID.gone })).toBe(undefined);
      } finally {
        await filler.close();
        await watcher.close();
      }
    });

    it("agrees on every record shape: the import stamps exactly what the scan then skips and the clear then removes", async () => {
      const shapes = RECORD_SHAPES.map((shape, index) => ({ ...shape, id: shapeId({ index }) }));
      await client.db
        .insert(codexPassTable)
        .values(shapes.map(({ id }) => bytelessRow({ artifactId: id, summary: "shape" })));
      for (const { id, json } of shapes) {
        await client.db.execute(sql`UPDATE codex_pass SET record = ${json}::jsonb WHERE id = ${id}::uuid`);
      }
      const codes = async (): Promise<string[]> =>
        Promise.all(
          shapes.map(async ({ id }) => unwrapErr(await passPort().read({ artifactId: id, home: HOME })).code),
        );
      const recordsOf = async (): Promise<unknown[]> =>
        Promise.all(shapes.filter((shape) => !shape.object).map(async ({ id }) => storedRecordOf({ id })));
      const nonObjectsBefore = await recordsOf();

      const imported = await importLeg({ expectRetired: undefined });
      const retired = shapes.filter((shape) => shape.object && !shape.stamped).length;
      expect([imported.refused, imported.notes]).toEqual([[], [RETIRED_NOTE.replace(/^1 /, `${String(retired)} `)]]);
      expect(await codes()).toEqual(shapes.map((shape) => (shape.object ? SOURCE_GONE : IMPORT_REQUIRED)));
      expect(await recordsOf()).toEqual(nonObjectsBefore);

      await client.db.execute(sql.raw(CLEAR_SOURCE_GONE_STAMPS_SQL));
      expect(await codes()).toEqual(shapes.map(() => IMPORT_REQUIRED));
      expect(await recordsOf()).toEqual(nonObjectsBefore);
    });

    /** One row's whole `record` jsonb, as stored. */
    const storedRecordOf = async ({ id }: { id: string }): Promise<unknown> => {
      const [row] = await client.db
        .select({ record: codexPassTable.record })
        .from(codexPassTable)
        .where(eq(codexPassTable.id, id));
      return row!.record;
    };
  },
);

const SOURCE_GONE = "CODEX_PASS_SOURCE_GONE";
const IMPORT_REQUIRED = "CODEX_PASS_IMPORT_REQUIRED";
const STAMP = `{"home":"${HOME}","judgedAtIso":"2026-12-09T00:00:00.000Z"}`;

/**
 * Every shape a byte-less row's `record` jsonb can take, none with a legacy directory: whether it is an object (the
 * only kind a stamp can be merged into) and whether it already holds a stamp in the import's exact shape. SQL NULL is
 * absent because the column is NOT NULL.
 */
const RECORD_SHAPES: readonly { json: string; object: boolean; stamped: boolean }[] = [
  { json: "[]", object: false, stamped: false },
  { json: `[${STAMP}]`, object: false, stamped: false },
  { json: '"text"', object: false, stamped: false },
  { json: "7", object: false, stamped: false },
  { json: "true", object: false, stamped: false },
  { json: "null", object: false, stamped: false },
  { json: "{}", object: true, stamped: false },
  { json: '{"sourceGone":false}', object: true, stamped: false },
  { json: '{"sourceGone":"gone"}', object: true, stamped: false },
  { json: '{"sourceGone":[]}', object: true, stamped: false },
  { json: '{"sourceGone":null}', object: true, stamped: false },
  { json: `{"sourceGone":{"home":"${HOME}"}}`, object: true, stamped: false },
  { json: `{"sourceGone":{"home":"${HOME}","judgedAtIso":7}}`, object: true, stamped: false },
  { json: `{"sourceGone":{"home":"${HOME}","judgedAtIso":"x","extra":1}}`, object: true, stamped: false },
  { json: `{"sourceGone":${STAMP}}`, object: true, stamped: true },
];

/** A distinct pass id per record shape, clear of the named ids above. */
function shapeId({ index }: { index: number }): string {
  return `00000000-0000-4000-8000-${String(200 + index).padStart(12, "0")}`;
}

/** Wait until some session on this database is waiting on a lock, bounded so a missed wait fails rather than hangs. */
async function untilBlockedOnALock({ watcher }: { watcher: StoreClient }): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const [row] = await watcher.db.execute<{ waiting: number }>(
      sql`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (row!.waiting > 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the retirement never blocked on the uncommitted fill");
}
