/**
 * The checkpoint set — drafts as `slack-checkpoint-drafts` rows ordered by the `slack-checkpoint-log` stream, rounds
 * read off the stored verdicts — over the in-memory fakes (the REAL orchestration). The retired
 * `live/slack/checkpoints/` layout is written only where the one-time import is the subject, and the drop only where
 * the materialised working copies are.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  draftFileName,
  materialiseCheckpointSet,
  readCheckpointRounds,
  readDraftCheckpoints,
  writeDraftCheckpoint,
} from "../../../../live/turn/checkpointStore.js";
import { TurnRecordErrors } from "../../../../live/turn/turnRecordErrors.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../ledgerFake.js";
import { inMemoryTurnStores } from "../../../turnStoresFake.js";

const askIdentity = { channel: "C0TEST", messageTs: "1789046247.801199", threadTs: "1788927159.102999" };
const ASK_KEY = "C0TEST-1789046247.801199";
const DISPATCH_ID = '["C0TEST","1789046247.801199","1788927159.102999"]';

let home: string;
let fixture: ReturnType<typeof inMemoryTurnStores>;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "slop-checkpoint-store-"));
  fixture = inMemoryTurnStores({ now: () => new Date("2026-12-01T00:00:00.000Z") });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/**
 * Checkpoint one draft into the test's own stores.
 *
 * @param atIso when validate accepted it
 * @param digest the digest to key it by
 * @param leaseExpiresAt the generation token to record
 * @param text the draft's bytes
 * @returns the draft's stored name
 */
async function checkpoint({
  atIso = "2026-09-10T13:40:00.000Z",
  digest = "sha256:aaaa",
  leaseExpiresAt = "2026-09-10T15:00:00.000Z",
  text = '{"lead":"first"}',
}: {
  atIso?: string;
  digest?: string;
  leaseExpiresAt?: string;
  text?: string;
} = {}): Promise<string> {
  return unwrap(
    await writeDraftCheckpoint({
      answerText: text,
      askIdentity,
      atIso,
      digest,
      dispatchId: DISPATCH_ID,
      home,
      leaseExpiresAt,
      turnRecords: fixture.stores.turnRecords,
    }),
  );
}

/**
 * Every draft the ask's log names, read back.
 *
 * @returns the drafts, or the store's refusal
 */
function drafts(): ReturnType<typeof readDraftCheckpoints> {
  return readDraftCheckpoints({ askIdentity, home, turnRecords: fixture.stores.turnRecords });
}

describe("writeDraftCheckpoint", () => {
  it("stores the worker's own bytes verbatim, under the digest's own name", async () => {
    const name = await checkpoint({ text: '{"lead":"first","body":[]}' });

    expect(name).toBe("draft-sha256-aaaa.json");
    const read = unwrap(await drafts());
    expect(read.map((entry) => [entry.draftFile, entry.text])).toStrictEqual([
      [draftFileName({ digest: "sha256:aaaa" }), '{"lead":"first","body":[]}'],
    ]);
  });

  it("orders drafts oldest first, in the order they validated", async () => {
    await checkpoint({ atIso: "2026-09-10T13:40:00.000Z", digest: "sha256:aaaa" });
    await checkpoint({ atIso: "2026-09-10T13:55:00.000Z", digest: "sha256:bbbb" });

    const read = unwrap(await drafts());
    expect(read.map((entry) => entry.answerDigest)).toStrictEqual(["sha256:aaaa", "sha256:bbbb"]);
    expect(read.map((entry) => entry.recordedAtIso)).toStrictEqual([
      "2026-09-10T13:40:00.000Z",
      "2026-09-10T13:55:00.000Z",
    ]);
  });

  it("carries the generation token a later session compares itself against", async () => {
    await checkpoint({ leaseExpiresAt: "2026-09-10T15:00:00.000Z" });
    expect(unwrap(await drafts())[0]!.leaseExpiresAt).toBe("2026-09-10T15:00:00.000Z");
  });

  it("re-checkpointing the same bytes stores ONE draft row — the second insert is a no-op — and logs both", async () => {
    const first = await checkpoint({ text: '{"lead":"same"}' });
    const second = await checkpoint({ text: '{"lead":"same"}' });

    expect(second).toBe(first);
    expect(fixture.fakes.checkpointDrafts.store.rows.size).toBe(1);
    expect(unwrap(await drafts()).map((entry) => entry.draftFile)).toStrictEqual([
      "draft-sha256-aaaa.json",
      "draft-sha256-aaaa.json",
    ]);
  });
});

describe("readDraftCheckpoints", () => {
  it("is empty for an ask that never checkpointed one", async () => {
    expect(unwrap(await drafts())).toStrictEqual([]);
  });

  it("drops a row whose draft is not stored, rather than naming a draft nothing can open", async () => {
    const row = {
      answerDigest: "sha256:cccc",
      dispatchId: DISPATCH_ID,
      draftFile: "draft-sha256-cccc.json",
      leaseExpiresAt: "2026-09-10T15:00:00.000Z",
      recordedAtIso: "2026-09-10T13:40:00.000Z",
    };
    await fixture.fakes.checkpointLog.append({
      home,
      line: JSON.stringify(row),
      stream: ASK_KEY,
      uniqueKey: undefined,
    });
    expect(unwrap(await drafts())).toStrictEqual([]);
  });

  it("skips a malformed row and keeps the sound ones around it", async () => {
    await checkpoint({ digest: "sha256:aaaa" });
    for (const line of ['{"not":"a row"}', "not json at all"]) {
      await fixture.fakes.checkpointLog.append({ home, line, stream: ASK_KEY, uniqueKey: undefined });
    }
    await checkpoint({ digest: "sha256:bbbb" });

    expect(unwrap(await drafts()).map((entry) => entry.answerDigest)).toStrictEqual(["sha256:aaaa", "sha256:bbbb"]);
  });

  it("refuses on an outage rather than reading the retired log left beside the stored one", async () => {
    await checkpoint({ digest: "sha256:aaaa" });
    const dir = join(stateHomePaths({ home }).live.slack.checkpoints, ASK_KEY);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "log.jsonl"), "a retired line that must never be read\n", "utf8");

    fixture.fakes.checkpointLog.failNext({ code: "storeUnavailable" });
    expect(unwrapErr(await drafts())).toStrictEqual(
      TurnRecordErrors.storeUnavailable({
        doing: "be opened",
        reason: LEDGER_FAKE_OUTAGE_REASON,
        register: "slack-checkpoint-log",
      }),
    );
    expect(unwrap(await drafts()).map((entry) => entry.answerDigest)).toStrictEqual(["sha256:aaaa"]);
  });
});

describe("the one-time import of live/slack/checkpoints", () => {
  it("imports the draft and its log once, and never reads an edit to either afterwards", async () => {
    const dir = join(stateHomePaths({ home }).live.slack.checkpoints, ASK_KEY);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "draft-sha256-aaaa.json"), '{"lead":"retired"}', "utf8");
    const row = {
      answerDigest: "sha256:aaaa",
      dispatchId: DISPATCH_ID,
      draftFile: "draft-sha256-aaaa.json",
      leaseExpiresAt: "2026-09-10T15:00:00.000Z",
      recordedAtIso: "2026-09-10T13:40:00.000Z",
      schemaVersion: 1,
    };
    writeFileSync(join(dir, "log.jsonl"), `${JSON.stringify(row)}\n`, "utf8");

    expect(unwrap(await drafts()).map((entry) => entry.text)).toStrictEqual(['{"lead":"retired"}']);
    writeFileSync(join(dir, "draft-sha256-aaaa.json"), '{"lead":"edited"}', "utf8");
    writeFileSync(join(dir, "log.jsonl"), `${JSON.stringify(row)}\n${JSON.stringify(row)}\n`, "utf8");

    expect(unwrap(await drafts()).map((entry) => entry.text)).toStrictEqual(['{"lead":"retired"}']);
  });
});

describe("readCheckpointRounds / materialiseCheckpointSet", () => {
  const verdict = JSON.stringify({
    answerDigest: "sha256:aaaa",
    authorSession: "author",
    claims: [{ evidence: "the thread", impact: "high", support: "supported", text: "a claim" }],
    outcome: "broken",
    reviewerSession: "reviewer workspace workspace:3 (id-workspace:3)",
    schemaVersion: 1,
  });
  const archive = "verdict-superseded-workspace-3-2026-09-10T13-45-00-000Z.json";

  it("orders the stored archives as rounds and reads each verdict", async () => {
    await fixture.stores.turnRecords.reviews.insertVerdict({ askKey: ASK_KEY, fileName: archive, home, text: verdict });

    const rounds = unwrap(await readCheckpointRounds({ askIdentity, home, turnRecords: fixture.stores.turnRecords }));

    expect(rounds.map((entry) => [entry.round.file, entry.verdict?.outcome])).toStrictEqual([[archive, "broken"]]);
  });

  it("writes the latest draft and every round's verdict into the ask's drop, naming the directory they sit in", async () => {
    await checkpoint({ digest: "sha256:aaaa", text: '{"lead":"draft"}' });
    await fixture.stores.turnRecords.reviews.insertVerdict({ askKey: ASK_KEY, fileName: archive, home, text: verdict });

    const placed = unwrap(
      await materialiseCheckpointSet({ askIdentity, home, turnRecords: fixture.stores.turnRecords }),
    );

    expect(placed.set.drafts.map((entry) => entry.draftFile)).toStrictEqual(["draft-sha256-aaaa.json"]);
    expect(readFileSync(join(placed.dir!, "draft-sha256-aaaa.json"), "utf8")).toBe('{"lead":"draft"}');
    expect(readFileSync(join(placed.dir!, archive), "utf8")).toBe(verdict);
  });

  it("names no directory when there is nothing to resume from", async () => {
    const placed = unwrap(
      await materialiseCheckpointSet({ askIdentity, home, turnRecords: fixture.stores.turnRecords }),
    );
    expect(placed).toStrictEqual({ dir: undefined, set: { drafts: [], rounds: [] } });
  });
});
