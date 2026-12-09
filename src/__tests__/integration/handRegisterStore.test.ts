/**
 * The hand-step register against a REAL store: what the file-backed fake (`../handRegisterFixture.ts`) cannot prove —
 * two racing first readers importing the old files once, in file order; the advisory lock serialising two writers so
 * the second decides against the first's commit; a decision's refusal inserting nothing; the witness refusing a file
 * an old build appended to after the import; and a line that is not UTF-8 surviving the round trip as its bytes.
 *
 * OPT-IN, and never in CI: it needs a real, migrated local store, and there is none in any lane. Point it at a
 * THROWAWAY database in the running stack — never `postgres`, which is the live fleet's. This file deletes every
 * row of the three `hand_step_*` tables, and both hand-step import markers, before and after every case:
 *
 *   createdb -h 127.0.0.1 -p 55322 -U postgres hand_steps_proof
 *   SLOPWEAVER_STORE_URL=postgresql://postgres:postgres@127.0.0.1:55322/hand_steps_proof slopweaver store push
 *   HAND_STEPS_PROOF_URL=postgresql://postgres:postgres@127.0.0.1:55322/hand_steps_proof \
 *     yarn vitest run --config config/vitest/integration.ts src/__tests__/integration/handRegisterStore.test.ts
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { HandStepErrors } from "../../hand/errors.js";
import { handHomeFilePaths } from "../../hand/registerHomeFiles.js";
import { storeHandRegisterPort } from "../../hand/registerPort.js";
import { productionHandRegisterSeams } from "../../hand/registerStore.js";
import { handRowsReadOf } from "../../hand/storedRegister.js";
import { err, ok, unwrap, unwrapErr } from "../../lib/result.js";
import { openStore, STORE_URL_ENV, type StoreClient } from "../../store/client.js";
import { handStepEventTable, handStepLineRetirementTable, handStepShotTable } from "../../store/schema/handSteps.js";
import { homeFileImportTable } from "../../store/schema/homeFileImport.js";
import { refuseLiveStore } from "../proofStoreUrl.js";

const PROOF_URL = process.env["HAND_STEPS_PROOF_URL"];

/** A settled-row line for one id, as the register writes it. */
function settledLine({ id }: { id: string }): string {
  return JSON.stringify({
    bySession: "proof",
    did: "done in the proof",
    id,
    kind: "settled",
    settledIso: "2026-12-09T00:00:00.000Z",
  });
}

describe.skipIf(PROOF_URL === undefined)("the hand-step register in a real store", () => {
  let client: StoreClient;
  let home = "";

  const port = storeHandRegisterPort({ seams: productionHandRegisterSeams() });

  const clearTheRegister = async (): Promise<void> => {
    await client.db.delete(handStepLineRetirementTable);
    await client.db.delete(handStepEventTable);
    await client.db.delete(handStepShotTable);
    await client.db
      .delete(homeFileImportTable)
      .where(inArray(homeFileImportTable.register, ["hand-steps", "hand-step-shots"]));
  };

  /** Write the old register under the case's home. */
  const writeRegister = ({ bytes }: { bytes: Buffer }): void => {
    const path = handHomeFilePaths({ home }).register;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  };

  beforeAll(() => {
    refuseLiveStore({ url: PROOF_URL!, variable: "HAND_STEPS_PROOF_URL" });
    client = openStore({ url: PROOF_URL! });
  });

  afterAll(async () => {
    await clearTheRegister();
    await client.close();
  });

  beforeEach(async () => {
    // Per case, not once: `setup-ambient-home.ts` clears the selector after EVERY test.
    process.env[STORE_URL_ENV] = PROOF_URL!;
    await clearTheRegister();
    home = mkdtempSync(join(tmpdir(), "hand-steps-proof-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("imports the old register once under two racing first readers, in file order, keeping a non-UTF-8 line as bytes", async () => {
    const bad = Buffer.from([0x7b, 0xff, 0xfe, 0x7d]);
    writeRegister({
      bytes: Buffer.concat([
        Buffer.from(`${settledLine({ id: "a" })}\n\n`),
        bad,
        Buffer.from(`\n${settledLine({ id: "b" })}\n`),
      ]),
    });

    const [left, right] = await Promise.all([port.read({ home }), port.read({ home })]);
    const markers = await client.db
      .select()
      .from(homeFileImportTable)
      .where(eq(homeFileImportTable.register, "hand-steps"));

    expect(unwrap(left)).toEqual(unwrap(right));
    expect(unwrap(left).lines.map((line) => line.lineNumber)).toEqual([1, 3, 4]);
    expect(unwrap(left).lines[1]!.line.equals(bad)).toBe(true);
    expect(handRowsReadOf({ stored: unwrap(left) }).unparsed.map((error) => error.code)).toEqual(["CORRUPT_ROW"]);
    expect(markers.map((marker) => [marker.sourceState, marker.records])).toEqual([["present", 3]]);
  });

  it("serialises two writers so the second decides against the first's commit, and numbers on from the import", async () => {
    writeRegister({ bytes: Buffer.from(`${settledLine({ id: "a" })}\n`) });
    const decideOnce = ({ tag }: { tag: string }) =>
      port.commit({
        decide: (stored) =>
          ok({
            answer: `${tag}:${String(stored.lines.length)}`,
            lines: [settledLine({ id: tag })],
            retirements: [],
            shots: [],
          }),
        home,
      });

    const answers = (await Promise.all([decideOnce({ tag: "x" }), decideOnce({ tag: "y" })])).map((answer) =>
      unwrap(answer),
    );
    const after = unwrap(await port.read({ home }));

    // Whichever writer won the lock saw one line; the other saw the winner's commit too.
    const counts = answers.map((answer) => answer.slice(answer.indexOf(":") + 1));
    expect(counts.toSorted((a, b) => a.localeCompare(b))).toEqual(["1", "2"]);
    expect(after.lines.map((line) => line.lineNumber)).toEqual([1, 2, 3]);
  });

  it("imports a register too long for one statement's parameters, every line in order", async () => {
    // 40,000 lines bind 80,000 parameters inserted whole, past the 65,535 one statement allows.
    writeRegister({ bytes: Buffer.from("{}\n".repeat(40_000)) });

    const stored = unwrap(await port.read({ home }));

    expect(stored.lines.length).toBe(40_000);
    expect(stored.lines.at(-1)!.lineNumber).toBe(40_000);
  });

  it("inserts nothing for a refused decision", async () => {
    const refused = await port.commit({ decide: () => err(HandStepErrors.unknownStep({ id: "nope" })), home });
    const after = unwrap(await port.read({ home }));

    expect(unwrapErr(refused).code).toBe("UNKNOWN_STEP");
    expect(after.lines).toEqual([]);
  });

  it("refuses every operation once an old build appends to the imported file", async () => {
    writeRegister({ bytes: Buffer.from(`${settledLine({ id: "a" })}\n`) });
    unwrap(await port.read({ home }));
    appendFileSync(handHomeFilePaths({ home }).register, `${settledLine({ id: "late" })}\n`);

    const read = await port.read({ home });
    const write = await port.commit({
      decide: () => ok({ answer: 1, lines: ["{}"], retirements: [], shots: [] }),
      home,
    });

    expect(unwrapErr(read).code).toBe("REGISTER_HOME_FILE_CHANGED");
    expect(unwrapErr(write).code).toBe("REGISTER_HOME_FILE_CHANGED");
    expect((await client.db.select().from(handStepEventTable)).length).toBe(1);
  });
});
