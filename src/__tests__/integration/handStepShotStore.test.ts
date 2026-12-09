/**
 * A hand step's picture against a REAL store: what the file-backed fake (`../handRegisterFixture.ts`) cannot prove —
 * the picture and the posting naming it committing in ONE transaction, a refused decision or a failed transaction
 * leaving neither, identical bytes held once, a picture held under its digest with other bytes refused rather than
 * overwritten, the old pictures imported once into a store an earlier build already imported the register into, a
 * missing or corrupt old picture never fabricated, the six hand singleton ids admitted by the id CHECK, the Queue's
 * `hands` notification sent only on commit, and the console's own read answering exactly the stored bytes.
 *
 * OPT-IN, and never in CI: it needs a real, migrated store. Point it at a THROWAWAY database — never `postgres`, the
 * live fleet's. This file deletes every row of the three `hand_step_*` tables, both hand-step import markers and the
 * six hand singleton rows, before and after every case:
 *
 *   docker run -d --rm --label slopweaver-lap-store -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=hand_runtime_proof \
 *     -p 127.0.0.1::5432 postgres:17
 *   SLOPWEAVER_ALLOW_UNLANDED_MIGRATION=1 SLOPWEAVER_STORE_URL=postgresql://postgres:postgres@127.0.0.1:<port>/hand_runtime_proof \
 *     slopweaver store push --no-generate --home "$(mktemp -d)"
 *   HAND_STEP_SHOTS_PROOF_URL=postgresql://postgres:postgres@127.0.0.1:<port>/hand_runtime_proof \
 *     yarn vitest run --config config/vitest/integration.ts src/__tests__/integration/handStepShotStore.test.ts
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { eq, inArray } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { HandStepErrors } from "../../hand/errors.js";
import { appendHandPost } from "../../hand/multiAppend.js";
import { handHomeFilePaths } from "../../hand/registerHomeFiles.js";
import { type HandShotWrite, storeHandRegisterPort } from "../../hand/registerPort.js";
import { productionHandRegisterSeams } from "../../hand/registerStore.js";
import { handShotPath } from "../../hand/shotStore.js";
import { buildHandStep, type HandStep } from "../../hand/step.js";
import { err, ok, unwrap, unwrapErr } from "../../lib/result.js";
import { openStore, STORE_URL_ENV, type StoreClient } from "../../store/client.js";
import { handStepEventTable, handStepLineRetirementTable, handStepShotTable } from "../../store/schema/handSteps.js";
import { homeFileImportTable } from "../../store/schema/homeFileImport.js";
import { QUEUE_CHANGE_CHANNEL } from "../../store/schema/queueChangeNotify.js";
import { singletonRegisterTable } from "../../store/schema/singletonRegister.js";
import { refuseLiveStore } from "../proofStoreUrl.js";

const PROOF_URL = process.env["HAND_STEP_SHOTS_PROOF_URL"];

/** The six hand-step singleton rows this change admits. */
const HAND_SINGLETON_IDS = [
  "hand-push-state",
  "hand-snoozes",
  "hand-later-presses",
  "hand-note-mutes",
  "hand-escalation-holds",
  "hand-fleet-health-shown",
] as const;

const NOW = "2026-12-09T00:00:00.000Z";

/** A PNG header declaring this width — all a picture's checks read — and its name. */
function picture({ width }: { width: number }): HandShotWrite {
  const body = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]).copy(
    body,
  );
  body.writeUInt32BE(width, 16);
  body.writeUInt32BE(900, 20);
  return { body, sha256: createHash("sha256").update(body).digest("hex") };
}

/** A valid step posted as `id`, carrying a picture named `sha256`. */
function pictured({ id, sha256, what }: { id: string; sha256: string; what: string }): HandStep {
  return unwrap(
    buildHandStep({
      draft: {
        id,
        postedBy: "workspace:129",
        postedIso: "2026-11-02T08:50:27.957Z",
        shot: { boxes: [{ height: 10, label: "here", width: 10, x: 0, y: 0 }], height: 900, sha256, width: 1000 },
        unblocks: "handover run datadog-monitor-deploy",
        url: "https://console.cloud.google.com/",
        what: `${what} so the monitor deploy can finish`,
        witness: `slopweaver hand done ${id}`,
      },
    }),
  );
}

/** A step posting's register line. */
function postedLine({ step }: { step: HandStep }): string {
  return JSON.stringify({ kind: "posted", step });
}

/**
 * Wait for a condition the store reaches asynchronously, failing after a bound rather than hanging.
 *
 * @param until the condition
 * @param ms the bound
 */
async function eventually({ until, ms }: { until: () => boolean; ms: number }): Promise<void> {
  const deadline = Date.now() + ms;
  while (!until() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe.skipIf(PROOF_URL === undefined)("a hand step's picture in a real store", () => {
  let client: StoreClient;
  let home = "";

  const port = storeHandRegisterPort({ seams: productionHandRegisterSeams() });

  const clearAll = async (): Promise<void> => {
    await client.db.delete(handStepLineRetirementTable);
    await client.db.delete(handStepEventTable);
    await client.db.delete(handStepShotTable);
    await client.db
      .delete(homeFileImportTable)
      .where(inArray(homeFileImportTable.register, ["hand-steps", "hand-step-shots"]));
    await client.db.delete(singletonRegisterTable).where(inArray(singletonRegisterTable.id, [...HAND_SINGLETON_IDS]));
  };

  const heldShots = async (): Promise<readonly { sha256: string; body: Buffer }[]> =>
    client.db.select({ body: handStepShotTable.body, sha256: handStepShotTable.sha256 }).from(handStepShotTable);

  const lineCount = async (): Promise<number> => (await client.db.select().from(handStepEventTable)).length;

  /** Plant an old checkout's register and pictures under the case's home. */
  const plantHome = ({ lines, blobs }: { lines: readonly string[]; blobs: readonly HandShotWrite[] }): void => {
    const register = handHomeFilePaths({ home }).register;
    mkdirSync(dirname(register), { recursive: true });
    writeFileSync(register, lines.map((line) => `${line}\n`).join(""));
    for (const { sha256, body } of blobs) {
      const path = handShotPath({ home, sha256 });
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }
  };

  beforeAll(() => {
    refuseLiveStore({ url: PROOF_URL!, variable: "HAND_STEP_SHOTS_PROOF_URL" });
    client = openStore({ url: PROOF_URL! });
  });

  afterAll(async () => {
    await clearAll();
    await client.close();
  });

  beforeEach(async () => {
    // Per case, not once: `setup-ambient-home.ts` clears the selector after EVERY test.
    process.env[STORE_URL_ENV] = PROOF_URL!;
    await clearAll();
    home = mkdtempSync(join(tmpdir(), "hand-shots-proof-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("commits a posting and its picture together, and holds identical bytes once across two postings", async () => {
    const shot = picture({ width: 1000 });
    const first = pictured({ id: "first-signin", sha256: shot.sha256, what: "Sign in to Google Cloud first" });
    const second = pictured({ id: "second-signin", sha256: shot.sha256, what: "Sign in to Google Cloud again" });

    unwrap(await appendHandPost({ home, nowIso: NOW, register: port, shot, step: first, supersedes: undefined }));
    unwrap(await appendHandPost({ home, nowIso: NOW, register: port, shot, step: second, supersedes: undefined }));

    expect(await lineCount()).toBe(2);
    expect(await heldShots()).toEqual([{ body: shot.body, sha256: shot.sha256 }]);
  });

  it("records neither line nor picture for a refused decision", async () => {
    const shot = picture({ width: 1000 });
    const held = pictured({ id: "pick", sha256: picture({ width: 1001 }).sha256, what: "Sign in to Google Cloud" });
    unwrap(await appendHandPost({ home, nowIso: NOW, register: port, step: held, supersedes: undefined }));
    // The same id, now a DIFFERENT step carrying a different picture: refused under the lock.
    const conflicting = pictured({ id: "pick", sha256: shot.sha256, what: "Sign in somewhere else entirely" });

    const refused = await appendHandPost({
      home,
      nowIso: NOW,
      register: port,
      shot,
      step: conflicting,
      supersedes: undefined,
    });

    expect(unwrapErr(refused).code).toBe("STEP_ID_CONFLICT");
    expect(await lineCount()).toBe(1);
    expect(await heldShots()).toEqual([]);
  });

  it("rolls the line back with a picture the database refuses, leaving neither", async () => {
    const failed = await port.commit({
      decide: () =>
        ok({
          answer: "wrote",
          lines: [postedLine({ step: pictured({ id: "pick", sha256: "a".repeat(64), what: "Sign in" }) })],
          retirements: [],
          // Not a digest: the sha256 CHECK fails AFTER the line was inserted in the same transaction.
          shots: [{ body: picture({ width: 1000 }).body, sha256: "NOT-A-DIGEST" }],
        }),
      home,
    });

    expect(unwrapErr(failed).code).toBe("REGISTER_STORE_UNAVAILABLE");
    expect(await lineCount()).toBe(0);
    expect(await heldShots()).toEqual([]);
  });

  it("refuses a posting whose picture is held under its digest with other bytes, overwriting nothing", async () => {
    const shot = picture({ width: 1000 });
    const other = Buffer.from("other bytes under the same name");
    await client.db.insert(handStepShotTable).values({ body: other, byteLength: other.length, sha256: shot.sha256 });
    const step = pictured({ id: "pick", sha256: shot.sha256, what: "Sign in to Google Cloud" });

    const refused = await appendHandPost({ home, nowIso: NOW, register: port, shot, step, supersedes: undefined });

    expect(unwrapErr(refused)).toEqual(HandStepErrors.registerShotCorrupt({ sha256: shot.sha256 }));
    expect(await lineCount()).toBe(0);
    expect(await heldShots()).toEqual([{ body: other, sha256: shot.sha256 }]);
  });

  it("imports a valid old picture once into a store whose register an earlier build already imported", async () => {
    const shot = picture({ width: 1000 });
    const line = postedLine({ step: pictured({ id: "pick", sha256: shot.sha256, what: "Sign in to Google Cloud" }) });
    // The earlier build: the register imported, its picture not yet a row — the state a store PR 1 left.
    plantHome({ blobs: [], lines: [line] });
    unwrap(await port.read({ home }));
    await client.db.delete(homeFileImportTable).where(eq(homeFileImportTable.register, "hand-step-shots"));
    plantHome({ blobs: [shot], lines: [line] });

    const [left, right] = await Promise.all([port.read({ home }), port.read({ home })]);
    const markers = await client.db
      .select()
      .from(homeFileImportTable)
      .where(inArray(homeFileImportTable.register, ["hand-steps", "hand-step-shots"]));

    expect(unwrap(left)).toEqual(unwrap(right));
    expect(await heldShots()).toEqual([{ body: shot.body, sha256: shot.sha256 }]);
    expect(
      markers
        .map((marker) => [marker.register, marker.sourceState, marker.records])
        .toSorted((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
    ).toEqual([
      ["hand-step-shots", "present", 1],
      ["hand-steps", "present", 1],
    ]);
  });

  it("never fabricates a missing or corrupt old picture, and the register still reads", async () => {
    const missing = picture({ width: 1000 });
    const corrupt = picture({ width: 1001 });
    plantHome({
      blobs: [{ body: Buffer.from("changed under its name"), sha256: corrupt.sha256 }],
      lines: [
        postedLine({ step: pictured({ id: "missing-pic", sha256: missing.sha256, what: "Sign in to one" }) }),
        postedLine({ step: pictured({ id: "corrupt-pic", sha256: corrupt.sha256, what: "Sign in to two" }) }),
      ],
    });

    const stored = unwrap(await port.read({ home }));
    const [marker] = await client.db
      .select()
      .from(homeFileImportTable)
      .where(eq(homeFileImportTable.register, "hand-step-shots"));

    expect(stored.lines.length).toBe(2);
    expect(await heldShots()).toEqual([]);
    expect([marker!.sourceState, marker!.records]).toEqual(["present", 0]);
    expect(marker!.sourceSha256).toMatch(/^sha256:[0-9a-f]{64}$/u);
  });

  it("admits the six hand singleton ids by the id CHECK, and still refuses an undeclared one", async () => {
    await client.db
      .insert(singletonRegisterTable)
      .values(HAND_SINGLETON_IDS.map((id) => ({ document: {}, id, revision: 1 })));
    const held = await client.db
      .select({ id: singletonRegisterTable.id })
      .from(singletonRegisterTable)
      .where(inArray(singletonRegisterTable.id, [...HAND_SINGLETON_IDS]));

    expect(held.map((row) => row.id).toSorted()).toEqual([...HAND_SINGLETON_IDS].toSorted());
    await expect(
      client.db
        .insert(singletonRegisterTable)
        .values({ document: {}, id: "hand-state" as "hand-snoozes", revision: 1 }),
    ).rejects.toThrow();
  });

  it("notifies the Queue's hands only when a write commits", async () => {
    const heard: string[] = [];
    const listener = postgres(PROOF_URL!, { max: 1, onnotice: () => undefined });
    try {
      await listener.listen(QUEUE_CHANGE_CHANNEL, (payload) => heard.push(payload));
      await port.commit({
        decide: () => err(HandStepErrors.unknownStep({ id: "nope" })),
        home,
      });
      const failed = await port.commit({
        decide: () =>
          ok({ answer: 1, lines: ["{}"], retirements: [], shots: [{ body: Buffer.from("x"), sha256: "NOT" }] }),
        home,
      });
      expect(unwrapErr(failed).code).toBe("REGISTER_STORE_UNAVAILABLE");
      await eventually({ ms: 500, until: () => heard.includes("hands") });
      const beforeCommit = heard.filter((payload) => payload === "hands").length;

      unwrap(await port.commit({ decide: () => ok({ answer: 1, lines: ["{}"], retirements: [], shots: [] }), home }));
      await eventually({ ms: 5_000, until: () => heard.includes("hands") });

      // The first read's import marker writes no hand row, so the only `hands` heard is the committed line's.
      expect(beforeCommit).toBe(0);
      expect(heard.filter((payload) => payload === "hands").length).toBe(1);
    } finally {
      await listener.end({ timeout: 5 });
    }
  });

  it("serves the console exactly the stored bytes, and refuses a row whose bytes do not hash to its name", async () => {
    const shot = picture({ width: 1000 });
    const swapped = picture({ width: 1001 });
    await client.db.insert(handStepShotTable).values([
      { body: shot.body, byteLength: shot.body.length, sha256: shot.sha256 },
      { body: swapped.body, byteLength: swapped.body.length, sha256: "e".repeat(64) },
    ]);
    // The console is its own project, outside the root build's `rootDir`, so its module is loaded at run time.
    const site = (await import(fileURLToPath(new URL("../../../site/lib/handShotStore.ts", import.meta.url)))) as {
      handShotRowAt: (request: {
        url: string;
        sha256: string;
      }) => Promise<{ body: Uint8Array; byteLength: number } | undefined>;
      serveHandShot: (request: {
        sha256: string;
        readRow: (row: { readonly sha256: string }) => Promise<{ body: Uint8Array; byteLength: number } | undefined>;
      }) => Promise<Response>;
    };
    const { serveHandShot } = site;
    const readRow = ({ sha256 }: { sha256: string }) => site.handShotRowAt({ sha256, url: PROOF_URL! });

    const served = await serveHandShot({ readRow, sha256: shot.sha256 });
    const refused = await serveHandShot({ readRow, sha256: "e".repeat(64) });
    const absent = await serveHandShot({ readRow, sha256: "f".repeat(64) });

    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer()).equals(shot.body)).toBe(true);
    expect([refused.status, absent.status]).toEqual([404, 404]);
  });
});
