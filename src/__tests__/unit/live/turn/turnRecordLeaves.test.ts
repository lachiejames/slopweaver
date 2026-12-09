/**
 * The small leaves under the per-ask turn records: the drop a reviewer and a worker read files from, the
 * detective-wave port, the review port's verdict rows, and the two copies a review materialises into the drop. Every
 * port runs over the in-memory register fakes; the drop is a real directory under the test lane's runtime sandbox.
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { detectiveWavePortOver } from "../../../../live/turn/detectiveWaveStore.js";
import {
  CURRENT_VERDICT_COPY_FILE,
  materialiseCurrentVerdict,
  materialiseReviewedAnswer,
} from "../../../../live/turn/reviewMaterialise.js";
import { reviewPortOver } from "../../../../live/turn/reviewPort.js";
import { reviewedAnswerFileName } from "../../../../live/turn/reviewStore.js";
import { materialiseInDrop, turnDropDir } from "../../../../live/turn/turnDrop.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { inMemoryTurnStores } from "../../../turnStoresFake.js";

const ASK = { channel: "C1", messageTs: "1790000000.000100", threadTs: "1790000000.000100" };
const ASK_KEY = "C1-1790000000.000100";
const NOW = new Date("2026-10-01T00:00:00.000Z");

/** The throwaway home every case uses; the drop's runtime directory is keyed by its real path. */
let HOME = "";

beforeEach(() => {
  HOME = mkdtempSync(join(tmpdir(), "turn-record-leaves-"));
});

afterEach(() => {
  rmSync(HOME, { force: true, recursive: true });
});

describe("turnDropDir and materialiseInDrop", () => {
  it("refuses a home whose real path cannot be read, naming the drop as unavailable", () => {
    const refused = unwrapErr(turnDropDir({ home: join(HOME, "no-such-home"), identity: ASK }));

    expect(refused.code).toBe("TURN_DROP_UNAVAILABLE");
    expect(refused.message).toContain("has no real path");
  });

  it("makes the ask's drop owner-only, keyed by the ask, and writes a file into it", () => {
    const dir = unwrap(turnDropDir({ home: HOME, identity: ASK }));
    const path = unwrap(materialiseInDrop({ home: HOME, identity: ASK, name: "packet.md", text: "the packet" }));

    expect(dir.endsWith(join("turn-drops", ASK_KEY))).toBe(true);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(path).toBe(join(dir, "packet.md"));
    expect(readFileSync(path, "utf8")).toBe("the packet");
  });
});

describe("detectiveWavePortOver", () => {
  it("records a wave once, lists it under its own name, and refuses a second record of the same name", async () => {
    const { fakes } = inMemoryTurnStores({ now: () => NOW });
    const waves = detectiveWavePortOver({ register: fakes.detectiveWaves });

    unwrap(await waves.record({ home: HOME, identity: ASK, wave: { kind: "store" }, waveName: "store-1" }));
    const again = await waves.record({ home: HOME, identity: ASK, wave: { kind: "other" }, waveName: "store-1" });

    expect(unwrapErr(again).code).toBe("TURN_RECORD_ALREADY_EXISTS");
    expect(unwrap(await waves.listForAsk({ home: HOME, identity: ASK }))).toEqual([
      { updatedAt: NOW, wave: { kind: "store" }, waveName: "store-1" },
    ]);
  });

  it("lists nothing for another ask, even one whose key shares a prefix", async () => {
    const { fakes } = inMemoryTurnStores({ now: () => NOW });
    const waves = detectiveWavePortOver({ register: fakes.detectiveWaves });
    unwrap(await waves.record({ home: HOME, identity: ASK, wave: { kind: "store" }, waveName: "store-1" }));

    const other = { channel: "C1", messageTs: "1790000000.0001" };

    expect(unwrap(await waves.listForAsk({ home: HOME, identity: other }))).toEqual([]);
  });

  it("refuses a listing the store cannot answer, rather than reading it as no waves", async () => {
    const { fakes } = inMemoryTurnStores({ now: () => NOW });
    const waves = detectiveWavePortOver({ register: fakes.detectiveWaves });
    fakes.detectiveWaves.failNext({ code: "storeUnavailable" });

    expect(unwrapErr(await waves.listForAsk({ home: HOME, identity: ASK })).message).toContain(
      KEYED_FAKE_OUTAGE_REASON,
    );
  });
});

describe("reviewPortOver — verdict rows", () => {
  it("puts, reads back and deletes a verdict row at its revision", async () => {
    const { fakes } = inMemoryTurnStores({ now: () => NOW });
    const reviews = reviewPortOver({
      registers: {
        packets: fakes.reviewPackets,
        records: fakes.reviewRecords,
        reviewedAnswers: fakes.reviewedAnswers,
        verdicts: fakes.reviewVerdicts,
      },
    });

    unwrap(await reviews.putVerdict({ askKey: ASK_KEY, fileName: "verdict.json", home: HOME, text: "{}\n" }));
    const stored = unwrap(await reviews.readVerdict({ askKey: ASK_KEY, fileName: "verdict.json", home: HOME }))!;
    unwrap(
      await reviews.deleteVerdict({
        askKey: ASK_KEY,
        expectedRevision: stored.revision,
        fileName: "verdict.json",
        home: HOME,
      }),
    );

    expect(stored.document).toBe("{}\n");
    expect(unwrap(await reviews.readVerdict({ askKey: ASK_KEY, fileName: "verdict.json", home: HOME }))).toBe(
      undefined,
    );
  });
});

describe("materialiseCurrentVerdict and materialiseReviewedAnswer", () => {
  it("answers undefined, writing nothing, while no verdict or snapshot is stored", async () => {
    const { turnRecords } = inMemoryTurnStores({ now: () => NOW }).stores;

    expect(unwrap(await materialiseCurrentVerdict({ askIdentity: ASK, home: HOME, turnRecords }))).toBe(undefined);
    expect(
      unwrap(await materialiseReviewedAnswer({ askIdentity: ASK, digest: "sha256:aa", home: HOME, turnRecords })),
    ).toBe(undefined);
  });

  it("copies the stored verdict and the stored snapshot into the drop, byte for byte and pretty-printed", async () => {
    const { turnRecords } = inMemoryTurnStores({ now: () => NOW }).stores;
    unwrap(
      await turnRecords.reviews.putVerdict({
        askKey: ASK_KEY,
        fileName: "verdict.json",
        home: HOME,
        text: '{"outcome":"clean"}\n',
      }),
    );
    unwrap(
      await turnRecords.reviews.writeReviewedAnswer({
        askKey: ASK_KEY,
        fileName: reviewedAnswerFileName({ digest: "sha256:aa" }),
        home: HOME,
        snapshot: { lead: "the answer" },
      }),
    );

    const verdictCopy = unwrap(await materialiseCurrentVerdict({ askIdentity: ASK, home: HOME, turnRecords }))!;
    const answerCopy = unwrap(
      await materialiseReviewedAnswer({ askIdentity: ASK, digest: "sha256:aa", home: HOME, turnRecords }),
    )!;

    expect(verdictCopy.endsWith(CURRENT_VERDICT_COPY_FILE)).toBe(true);
    expect(readFileSync(verdictCopy, "utf8")).toBe('{"outcome":"clean"}\n');
    expect(readFileSync(answerCopy, "utf8")).toBe('{\n  "lead": "the answer"\n}\n');
  });
});
