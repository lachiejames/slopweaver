/**
 * The Codex pass scan READING a source-gone stamp (`src/store/fleet/codexPassSourceGone.ts`) over a REAL store: the
 * facts the in-memory port cannot prove — a byte-less row stamped in the one exact shape skipped by the scan and
 * refused as `CODEX_PASS_SOURCE_GONE` on a read, every other shape and every byte-bearing row read as before, the
 * unchanged import filling a stamped row whose directory comes back, and the one clear statement putting it all back.
 *
 * Nothing in the repository writes a stamp, so each case seeds one by SQL, in the shape the owner's store holds.
 * Before the reader, the store-backed scan refused WHOLE on the first byte-less row whose directory was gone, naming an
 * import that had no source to fill it. No test of that scan seeded such a row, which is why the first case starts
 * there.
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
import { ok, unwrap, unwrapErr } from "../../../lib/result.js";
import { openStore, type StoreClient } from "../../../store/client.js";
import { projectCodexPass } from "../../../store/fleet/codexPass.js";
import { CLEAR_SOURCE_GONE_STAMPS_SQL, SOURCE_GONE_KEY } from "../../../store/fleet/codexPassSourceGone.js";
import { codexPassTable } from "../../../store/schema/runs.js";
import { openProofTemplate, type ProofDatabase, type ProofTemplate, proofAdminUrl } from "../proofDatabase.js";

const ADMIN_URL = proofAdminUrl();
const HOME = "/h/codex-source-gone-proof";
const SOURCE_GONE = "CODEX_PASS_SOURCE_GONE";
const IMPORT_REQUIRED = "CODEX_PASS_IMPORT_REQUIRED";
const FILLED_NOTE = "1 pass(es) stored without exact bytes, or as an unreadable sentinel, filled from their files";
/** The stamp in the one shape the reader accepts, as the owner's store holds it. */
const STAMP = { home: HOME, judgedAtIso: "2026-12-09T00:00:00.000Z" };

/** Pass ids: a gone one, a second gone one, and one whose directory is (or comes back) present. */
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

/** A byte-less row carrying the stamp, as the owner's store holds 15402 of them. */
const stampedRow = ({ artifactId, summary }: { artifactId: string; summary: string }) => {
  const row = bytelessRow({ artifactId, summary });
  return { ...row, record: { ...row.record, [SOURCE_GONE_KEY]: STAMP } };
};

/** Write a finished legacy pass directory for one id. */
const writePassDir = ({ tree, artifactId, summary }: { tree: string; artifactId: string; summary: string }) => {
  mkdirSync(join(tree, artifactId));
  writeFileSync(join(tree, artifactId, "artifact.md"), `# ${summary}\n`);
  writeFileSync(join(tree, artifactId, "record.json"), passRecordText({ record: planRecord({ artifactId, summary }) }));
};

describe.skipIf(ADMIN_URL === undefined)("reading source-gone Codex pass stamps, over a real store", () => {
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

  /** One row's whole `record` jsonb, as stored. */
  const storedRecordOf = async ({ id }: { id: string }): Promise<Readonly<Record<string, unknown>>> => {
    const [row] = await client.db
      .select({ record: codexPassTable.record })
      .from(codexPassTable)
      .where(eq(codexPassTable.id, id));
    return row!.record;
  };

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

  it("refuses the scan on an unstamped byte-less row, and skips a stamped one beside a readable pass", async () => {
    await client.db
      .insert(codexPassTable)
      .values([
        bytelessRow({ artifactId: ID.gone, summary: "gone" }),
        legacyRow({ artifactId: ID.back, summary: "kept" }),
      ]);
    const refused = unwrapErr(await passPort().scan({ home: HOME }));
    expect([refused.code, refused.message.includes(ID.gone)]).toEqual([IMPORT_REQUIRED, true]);

    await client.db.execute(
      sql`UPDATE codex_pass SET record = record || ${JSON.stringify({ [SOURCE_GONE_KEY]: STAMP })}::jsonb WHERE id = ${ID.gone}::uuid`,
    );
    const scan = unwrap(await passPort().scan({ home: HOME }));
    expect([scan.records.map((read) => read.artifactId), scan.unreadable]).toEqual([[ID.back], 0]);
    const read = unwrapErr(await passPort().read({ artifactId: ID.gone, home: HOME }));
    expect([read.code, read.message.includes("import-fleet")]).toEqual([SOURCE_GONE, false]);
    expect(unwrap(await passPort().read({ artifactId: ID.back, home: HOME }))).toEqual(
      planRecord({ artifactId: ID.back, summary: "kept" }),
    );
  });

  it("reads a stamped row again once its directory comes back and the unchanged import leg fills it", async () => {
    await client.db.insert(codexPassTable).values([stampedRow({ artifactId: ID.gone, summary: "returned" })]);
    expect(unwrapErr(await passPort().read({ artifactId: ID.gone, home: HOME })).code).toBe(SOURCE_GONE);

    writePassDir({ artifactId: ID.gone, summary: "returned", tree });
    const refilled = await runCodexLeg({ client, home: HOME, orchestrationDir: tree });
    expect([refilled.refused, refilled.notes]).toEqual([[], [FILLED_NOTE]]);
    expect(unwrap(await passPort().read({ artifactId: ID.gone, home: HOME }))).toEqual(
      planRecord({ artifactId: ID.gone, summary: "returned" }),
    );
    expect((await storedRecordOf({ id: ID.gone }))[SOURCE_GONE_KEY]).toBe(undefined);
    const scan = unwrap(await passPort().scan({ home: HOME }));
    expect(scan.records.map((record) => record.artifactId)).toEqual([ID.gone]);
  });

  it("ignores a stamp on a row that holds either byte column, so no evidence is ever hidden by one", async () => {
    const held = legacyRow({ artifactId: ID.back, summary: "held" });
    const half = legacyRow({ artifactId: ID.gone, summary: "half" });
    await client.db.insert(codexPassTable).values([
      { ...held, record: { ...held.record, [SOURCE_GONE_KEY]: STAMP } },
      { ...half, record: { ...half.record, [SOURCE_GONE_KEY]: STAMP }, recordBytes: null },
    ]);

    expect(unwrapErr(await passPort().scan({ home: HOME })).message).toContain(ID.gone);
    expect(unwrap(await passPort().read({ artifactId: ID.back, home: HOME }))).toEqual(
      planRecord({ artifactId: ID.back, summary: "held" }),
    );
    expect(unwrapErr(await passPort().read({ artifactId: ID.gone, home: HOME })).code).toBe(IMPORT_REQUIRED);
  });

  it("puts the store back with the one clear statement, leaving a byte-bearing row's key alone", async () => {
    const held = legacyRow({ artifactId: ID.back, summary: "held" });
    await client.db
      .insert(codexPassTable)
      .values([
        stampedRow({ artifactId: ID.gone, summary: "gone" }),
        stampedRow({ artifactId: ID.also, summary: "also" }),
        { ...held, record: { ...held.record, [SOURCE_GONE_KEY]: STAMP } },
      ]);
    expect(unwrap(await passPort().scan({ home: HOME })).records.map((read) => read.artifactId)).toEqual([ID.back]);

    await client.db.execute(sql.raw(CLEAR_SOURCE_GONE_STAMPS_SQL));
    expect((await storedRecordOf({ id: ID.gone }))[SOURCE_GONE_KEY]).toBe(undefined);
    expect((await storedRecordOf({ id: ID.also }))[SOURCE_GONE_KEY]).toBe(undefined);
    expect((await storedRecordOf({ id: ID.back }))[SOURCE_GONE_KEY]).toEqual(STAMP);
    expect(unwrapErr(await passPort().scan({ home: HOME })).code).toBe(IMPORT_REQUIRED);
  });

  it("agrees on every record shape: the scan skips, and the clear removes, exactly the one stamp shape", async () => {
    const shapes = RECORD_SHAPES.map((shape, index) => ({ ...shape, id: shapeId({ index }) }));
    await client.db
      .insert(codexPassTable)
      .values(shapes.map(({ id }) => bytelessRow({ artifactId: id, summary: "shape" })));
    for (const { id, json } of shapes) {
      await client.db.execute(sql`UPDATE codex_pass SET record = ${json}::jsonb WHERE id = ${id}::uuid`);
    }
    const codes = async (): Promise<string[]> =>
      Promise.all(shapes.map(async ({ id }) => unwrapErr(await passPort().read({ artifactId: id, home: HOME })).code));
    const unstamped = shapes.filter((shape) => !shape.stamped);
    const unstampedBefore = await Promise.all(unstamped.map(async ({ id }) => storedRecordOf({ id })));

    expect(await codes()).toEqual(shapes.map((shape) => (shape.stamped ? SOURCE_GONE : IMPORT_REQUIRED)));
    expect(unwrapErr(await passPort().scan({ home: HOME })).code).toBe(IMPORT_REQUIRED);

    await client.db.execute(sql.raw(CLEAR_SOURCE_GONE_STAMPS_SQL));
    expect(await codes()).toEqual(shapes.map(() => IMPORT_REQUIRED));
    expect(await Promise.all(unstamped.map(async ({ id }) => storedRecordOf({ id })))).toEqual(unstampedBefore);
    expect(await storedRecordOf({ id: shapes.find((shape) => shape.stamped)!.id })).toEqual({});
  });
});

const STAMP_JSON = JSON.stringify(STAMP);

/**
 * Every shape a byte-less row's `record` jsonb can take, none with a legacy directory, and whether it is the one
 * stamp shape the reader accepts. SQL NULL is absent because the column is NOT NULL.
 */
const RECORD_SHAPES: readonly { json: string; stamped: boolean }[] = [
  { json: "[]", stamped: false },
  { json: `[${STAMP_JSON}]`, stamped: false },
  { json: `[{"sourceGone":${STAMP_JSON}}]`, stamped: false },
  { json: '"text"', stamped: false },
  { json: "7", stamped: false },
  { json: "true", stamped: false },
  { json: "null", stamped: false },
  { json: "{}", stamped: false },
  { json: '{"sourceGone":false}', stamped: false },
  { json: '{"sourceGone":"gone"}', stamped: false },
  { json: '{"sourceGone":[]}', stamped: false },
  { json: '{"sourceGone":null}', stamped: false },
  { json: `{"sourceGone":{"home":"${HOME}"}}`, stamped: false },
  { json: `{"sourceGone":{"home":"${HOME}","judgedAtIso":7}}`, stamped: false },
  { json: `{"sourceGone":{"home":"${HOME}","judgedAtIso":"x","extra":1}}`, stamped: false },
  { json: `{"sourceGone":${STAMP_JSON}}`, stamped: true },
];

/** A distinct pass id per record shape, clear of the named ids above. */
function shapeId({ index }: { index: number }): string {
  return `00000000-0000-4000-8000-${String(200 + index).padStart(12, "0")}`;
}
