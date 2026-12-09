/**
 * `reviewStore` — the record, the packet and every verdict as store rows over the in-memory fakes (the REAL
 * orchestration), and the per-ask drop a reviewer writes its verdict into. The drop is a real directory under the
 * test's sandboxed runtime root; the retired `live/slack/reviews/` layout is written only where the one-time import
 * is the subject.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { parseSupersededVerdictName } from "../../../../live/turn/checkpoint.js";
import type { ReviewRecord } from "../../../../live/turn/review.js";
import {
  claimVerdictFile,
  ingestWaitingVerdict,
  restoreClaimedVerdict,
  reviewPaths,
} from "../../../../live/turn/reviewDrop.js";
import {
  archiveVerdictFile,
  linkVerdictArchive,
  markReviewerReleased,
  previousAnswerChanges,
  readReviewRecord,
  readReviewRecordState,
  readVerdictFile,
  supersededVerdictName,
  writeReview,
  writeReviewedAnswer,
} from "../../../../live/turn/reviewStore.js";
import { TurnRecordErrors } from "../../../../live/turn/turnRecordErrors.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { inMemoryTurnStores } from "../../../turnStoresFake.js";

/** The refusal `#lib/presentFile.js` throws for a pipe, socket or device, after the path it names. */
const NOT_REGULAR = "is not a regular file (a pipe, socket or device), so it is not read";

const ASK = { channel: "C1", messageTs: "1785000000.000100", threadTs: "1785000000.000100" };
const ASK_KEY = "C1-1785000000.000100";
const NOW = new Date("2026-12-01T00:00:00.000Z");

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A fresh home, and fresh in-memory turn stores over it. */
function fixture(): { home: string } & ReturnType<typeof inMemoryTurnStores> {
  const home = mkdtempSync(join(tmpdir(), "sw-review-store-"));
  homes.push(home);
  return { home, ...inMemoryTurnStores({ now: () => NOW }) };
}

function recordIn({ home }: { home: string }): ReviewRecord {
  const paths = unwrap(reviewPaths({ askIdentity: ASK, home }));
  return {
    ...ASK,
    answerDigest: "sha256:" + "a".repeat(64),
    answerPath: join(home, "answer.json"),
    authorSession: "author workspace workspace:1 (id-workspace:1)",
    carriedUnresolved: [],
    packetPath: paths.packet,
    reviewer: {
      endpointHandle: "surface:9",
      endpointId: "id-surface:9",
      handle: "workspace:9",
      harness: "cmux",
      host: "claude-code",
      sessionId: "id-workspace:9",
    },
    reviewerSession: "reviewer workspace workspace:9 (id-workspace:9)",
    round: 1,
    schemaVersion: 3,
    spawnedAt: "2026-08-25T00:00:00.000Z",
    verdictPath: paths.verdict,
  };
}

function verdictFor({ record, over = {} }: { record: ReviewRecord; over?: Record<string, unknown> }): string {
  return JSON.stringify({
    answerDigest: record.answerDigest,
    authorSession: record.authorSession,
    claims: [{ evidence: "the thread", impact: "high", support: "supported", text: "a claim" }],
    outcome: "clean",
    reviewerSession: record.reviewerSession,
    schemaVersion: 1,
    ...over,
  });
}

describe("reviewPaths", () => {
  it("keys the drop exactly like the dispatch record, under the runtime directory's turn-drops", () => {
    const { home } = fixture();
    const paths = unwrap(reviewPaths({ askIdentity: ASK, home }));
    expect(basename(paths.dir)).toBe(ASK_KEY);
    expect(basename(join(paths.dir, ".."))).toBe("turn-drops");
    expect(paths.packet).toBe(join(paths.dir, "packet.md"));
    expect(paths.verdict).toBe(join(paths.dir, "verdict.json"));
  });
});

describe("supersededVerdictName", () => {
  it("names the DISPLACED round, reducing both halves to what a filename carries unquoted", () => {
    expect(supersededVerdictName({ reviewer: "9C117B00-388D-4A50", spawnedAt: "2026-08-26T08:37:50.100Z" })).toBe(
      "verdict-superseded-9C117B00-388D-4A50-2026-08-26T08-37-50-100Z.json",
    );
  });

  it("falls back to a readable token rather than an empty name segment", () => {
    expect(supersededVerdictName({ reviewer: "…", spawnedAt: "-" })).toBe("verdict-superseded-unknown-unknown.json");
  });
});

describe("writeReview / readReviewRecord", () => {
  it("round-trips the record, stores the packet, and materialises it at the path the record names", async () => {
    const { home, stores } = fixture();
    const record = recordIn({ home });
    const turnRecords = stores.turnRecords;
    expect(unwrap(await writeReview({ home, packet: "# packet", record, turnRecords }))).toBeUndefined();
    expect(unwrap(await readReviewRecord({ askIdentity: ASK, home, turnRecords }))).toStrictEqual(record);
    expect(unwrap(await turnRecords.reviews.readPacket({ home, identity: ASK }))).toBe("# packet");
    expect(readFileSync(record.packetPath, "utf8")).toBe("# packet");
  });

  it("reads undefined when no review was ever opened", async () => {
    const { home, stores } = fixture();
    expect(unwrap(await readReviewRecord({ askIdentity: ASK, home, turnRecords: stores.turnRecords }))).toBe(undefined);
  });

  it("ARCHIVES the previous round's verdict, naming the round it displaced, and leaves no current verdict", async () => {
    const { home, stores } = fixture();
    const turnRecords = stores.turnRecords;
    const first = recordIn({ home });
    await writeReview({ home, packet: "# packet", record: first, turnRecords });
    writeFileSync(first.verdictPath, verdictFor({ record: first }), "utf8");
    const second: ReviewRecord = {
      ...first,
      answerDigest: "sha256:" + "b".repeat(64),
      reviewer: { ...first.reviewer, handle: "workspace:12", sessionId: "id-workspace:12" },
      reviewerSession: "reviewer workspace workspace:12 (id-workspace:12)",
      spawnedAt: "2026-08-25T01:00:00.000Z",
    };

    const archived = unwrap(await writeReview({ home, packet: "# packet 2", record: second, turnRecords }));

    expect(archived).toBe("verdict-superseded-id-workspace-9-2026-08-25T00-00-00-000Z.json");
    expect(existsSync(second.verdictPath)).toBe(false);
    expect(await readVerdictFile({ home, record: second, turnRecords })).toStrictEqual({ kind: "absent" });
    const row = unwrap(await turnRecords.reviews.readVerdict({ askKey: ASK_KEY, fileName: archived!, home }));
    expect(JSON.parse(row!.document).reviewerSession).toBe(first.reviewerSession);
  });
});

describe("readReviewRecordState", () => {
  it("is ABSENT when no review was opened, naming the store locator it looked at", async () => {
    const { home, stores } = fixture();
    expect(await readReviewRecordState({ askIdentity: ASK, home, turnRecords: stores.turnRecords })).toStrictEqual({
      kind: "absent",
      path: `store:slack-review-records/${ASK_KEY}`,
    });
  });

  it("is PRESENT with the parsed record when it reads", async () => {
    const { home, stores } = fixture();
    const record = recordIn({ home });
    await writeReview({ home, packet: "# packet", record, turnRecords: stores.turnRecords });
    expect(await readReviewRecordState({ askIdentity: ASK, home, turnRecords: stores.turnRecords })).toStrictEqual({
      kind: "present",
      path: `store:slack-review-records/${ASK_KEY}`,
      record,
    });
  });

  it("is UNREADABLE, never absent, for a retired record that was truncated — and the tolerant reader folds it", async () => {
    const { home, stores } = fixture();
    const dir = join(stateHomePaths({ home }).live.slack.reviews, ASK_KEY);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "record.json"), JSON.stringify(recordIn({ home })).slice(0, 40), "utf8");

    const state = await readReviewRecordState({ askIdentity: ASK, home, turnRecords: stores.turnRecords });
    expect(state.kind).toBe("unreadable");
    expect((state as { reason: string }).reason).toContain("not JSON: ");
    expect(unwrap(await readReviewRecord({ askIdentity: ASK, home, turnRecords: stores.turnRecords }))).toBe(undefined);
  });

  it("is UNREADABLE for a stored record the schema refuses", async () => {
    const { home, stores } = fixture();
    const dir = join(stateHomePaths({ home }).live.slack.reviews, ASK_KEY);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "record.json"), JSON.stringify({ ...recordIn({ home }), schemaVersion: 1 }), "utf8");

    const state = await readReviewRecordState({ askIdentity: ASK, home, turnRecords: stores.turnRecords });
    expect(state.kind).toBe("unreadable");
    expect((state as { reason: string }).reason).toContain("not a review record: ");
  });

  it("is UNREADABLE, never absent, when the store cannot be reached — an outage may hide a live reviewer", async () => {
    const { home, stores, fakes } = fixture();
    fakes.reviewRecords.failNext({ code: "storeUnavailable" });
    expect(await readReviewRecordState({ askIdentity: ASK, home, turnRecords: stores.turnRecords })).toStrictEqual({
      kind: "unreadable",
      path: `store:slack-review-records/${ASK_KEY}`,
      reason: TurnRecordErrors.storeUnavailable({
        doing: "be opened",
        reason: KEYED_FAKE_OUTAGE_REASON,
        register: "slack-review-records",
      }).message,
    });
  });
});

describe("the one-time import of live/slack/reviews", () => {
  it("imports the record, packet, verdicts and snapshot once, and never reads an edit to them afterwards", async () => {
    const { home, stores } = fixture();
    const turnRecords = stores.turnRecords;
    const record = recordIn({ home });
    const dir = join(stateHomePaths({ home }).live.slack.reviews, ASK_KEY);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "record.json"), JSON.stringify(record), "utf8");
    writeFileSync(join(dir, "packet.md"), "# old packet", "utf8");
    writeFileSync(join(dir, "verdict.json"), verdictFor({ record }), "utf8");
    const archive = "verdict-superseded-workspace-3-2026-08-24T00-00-00-000Z.json";
    writeFileSync(join(dir, archive), "an older round", "utf8");
    writeFileSync(join(dir, "answer-reviewed-sha256-aa.json"), JSON.stringify({ text: "reviewed" }), "utf8");

    // Each register imports on its own first operation, so each is read once before the files are edited.
    expect(unwrap(await readReviewRecord({ askIdentity: ASK, home, turnRecords }))).toStrictEqual(record);
    expect(unwrap(await turnRecords.reviews.readPacket({ home, identity: ASK }))).toBe("# old packet");
    writeFileSync(join(dir, "record.json"), JSON.stringify({ ...record, round: 7 }), "utf8");
    writeFileSync(join(dir, "packet.md"), "# edited", "utf8");

    expect(unwrap(await readReviewRecord({ askIdentity: ASK, home, turnRecords }))).toStrictEqual(record);
    expect(unwrap(await turnRecords.reviews.readPacket({ home, identity: ASK }))).toBe("# old packet");
    const verdicts = unwrap(await turnRecords.reviews.verdicts({ askKey: ASK_KEY, home }));
    expect(verdicts.map((file) => [file.fileName, file.document])).toStrictEqual([
      [archive, "an older round"],
      ["verdict.json", verdictFor({ record })],
    ]);
    const snapshots = unwrap(await turnRecords.reviews.reviewedAnswers({ askKey: ASK_KEY, home }));
    expect(snapshots.map((file) => [file.fileName, file.document])).toStrictEqual([
      ["answer-reviewed-sha256-aa.json", { text: "reviewed" }],
    ]);
  });

  it("refuses on an outage rather than reading the retired file that differs from the stored row", async () => {
    const { home, stores, fakes } = fixture();
    const turnRecords = stores.turnRecords;
    const record = recordIn({ home });
    await writeReview({ home, packet: "# packet", record, turnRecords });
    const dir = join(stateHomePaths({ home }).live.slack.reviews, ASK_KEY);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "record.json"), JSON.stringify({ ...record, round: 9 }), "utf8");

    fakes.reviewRecords.failNext({ code: "storeUnavailable" });
    const refused = await readReviewRecord({ askIdentity: ASK, home, turnRecords });
    expect(unwrapErr(refused)).toStrictEqual(
      TurnRecordErrors.storeUnavailable({
        doing: "be opened",
        reason: KEYED_FAKE_OUTAGE_REASON,
        register: "slack-review-records",
      }),
    );
    expect(unwrap(await readReviewRecord({ askIdentity: ASK, home, turnRecords }))).toStrictEqual(record);
  });
});

describe("archiveVerdictFile / linkVerdictArchive", () => {
  it("names the archive after the WRITER it is given and removes the current row", async () => {
    const { home, stores } = fixture();
    const turnRecords = stores.turnRecords;
    await turnRecords.reviews.putVerdict({ askKey: ASK_KEY, fileName: "verdict.json", home, text: "late" });

    const archived = unwrap(
      await archiveVerdictFile({
        askIdentity: ASK,
        home,
        reviewer: "workspace:971",
        spawnedAt: "2026-10-23T03:20:00.000Z",
        turnRecords,
      }),
    );

    expect(archived).toBe("verdict-superseded-workspace-971-2026-10-23T03-20-00-000Z.json");
    const verdicts = unwrap(await turnRecords.reviews.verdicts({ askKey: ASK_KEY, home }));
    expect(verdicts.map((file) => [file.fileName, file.document])).toStrictEqual([[archived, "late"]]);
  });

  it("NEVER OVERWRITES an archive already under that name — the second takes a numbered reviewer token", async () => {
    const { home, stores } = fixture();
    const turnRecords = stores.turnRecords;
    const taken = "verdict-superseded-workspace-971-2026-10-23T03-20-00-000Z.json";
    await turnRecords.reviews.insertVerdict({ askKey: ASK_KEY, fileName: taken, home, text: "first" });

    const archived = unwrap(
      await linkVerdictArchive({
        askKey: ASK_KEY,
        home,
        reviewer: "workspace:971",
        spawnedAt: "2026-10-23T03:20:00.000Z",
        text: "second",
        turnRecords,
      }),
    );

    expect(archived).toBe("verdict-superseded-workspace-971-2-2026-10-23T03-20-00-000Z.json");
    const read = unwrap(await turnRecords.reviews.readVerdict({ askKey: ASK_KEY, fileName: taken, home }));
    expect(read!.document).toBe("first");
    expect(parseSupersededVerdictName({ name: archived })).toStrictEqual({
      file: archived,
      reviewer: "workspace-971-2",
      spawnedAt: "2026-10-23T03:20:00.000Z",
      standing: false,
    });
  });

  it("answers undefined and moves nothing when no verdict stands", async () => {
    const { home, stores } = fixture();
    const turnRecords = stores.turnRecords;
    const archived = unwrap(
      await archiveVerdictFile({
        askIdentity: ASK,
        home,
        reviewer: "workspace:971",
        spawnedAt: "2026-10-23T03:20:00.000Z",
        turnRecords,
      }),
    );
    expect(archived).toBe(undefined);
    expect(unwrap(await turnRecords.reviews.verdicts({ askKey: ASK_KEY, home }))).toStrictEqual([]);
  });
});

describe("claimVerdictFile / restoreClaimedVerdict (the drop)", () => {
  it("takes the file off the drop's verdict path into a claim name checkpoint never reads, and puts it back", async () => {
    const { home } = fixture();
    const paths = unwrap(reviewPaths({ askIdentity: ASK, home }));
    writeFileSync(paths.verdict, "own", "utf8");

    const claimed = claimVerdictFile({ paths })!;

    expect(existsSync(paths.verdict)).toBe(false);
    expect(readFileSync(claimed, "utf8")).toBe("own");
    expect(basename(claimed).startsWith("verdict-claim-")).toBe(true);
    expect(parseSupersededVerdictName({ name: basename(claimed) })).toBe(undefined);
    expect(restoreClaimedVerdict({ claimed, paths })).toBe("restored");
    expect(readdirSync(paths.dir)).toStrictEqual(["verdict.json"]);
  });

  it("NEVER restores over a verdict that landed after the claim — both files survive", () => {
    const { home } = fixture();
    const paths = unwrap(reviewPaths({ askIdentity: ASK, home }));
    writeFileSync(paths.verdict, "claimed", "utf8");
    const claimed = claimVerdictFile({ paths })!;
    writeFileSync(paths.verdict, "newer", "utf8");

    expect(restoreClaimedVerdict({ claimed, paths })).toBe("path-taken");
    expect(readFileSync(paths.verdict, "utf8")).toBe("newer");
    expect(readFileSync(claimed, "utf8")).toBe("claimed");
  });

  it("claims nothing when the drop holds no verdict", () => {
    const { home } = fixture();
    const paths = unwrap(reviewPaths({ askIdentity: ASK, home }));
    expect(claimVerdictFile({ paths })).toBe(undefined);
    expect(readdirSync(paths.dir)).toStrictEqual([]);
  });
});

describe("ingestWaitingVerdict", () => {
  /** The ask's stored current verdict's bytes. */
  const storedCurrent = async ({
    home,
    stores,
  }: { home: string } & ReturnType<typeof inMemoryTurnStores>): Promise<string> =>
    unwrap(await stores.turnRecords.reviews.readVerdict({ askKey: ASK_KEY, fileName: "verdict.json", home }))!.document;

  it("NEVER puts a claim back when another writer stored the row first — the next reader would re-issue it over that row", async () => {
    const { home, stores, fakes } = fixture();
    const paths = unwrap(reviewPaths({ askIdentity: ASK, home }));
    unwrap(
      await stores.turnRecords.reviews.putVerdict({ askKey: ASK_KEY, fileName: "verdict.json", home, text: "stored" }),
    );
    writeFileSync(paths.verdict, "claimed", "utf8");
    fakes.reviewVerdicts.failNext({ code: "revisionConflict" });

    const ingested = await ingestWaitingVerdict({ askIdentity: ASK, home, turnRecords: stores.turnRecords });

    expect(unwrapErr(ingested).code).toBe("TURN_RECORD_REVISION_CONFLICT");
    expect(existsSync(paths.verdict)).toBe(false);
    const claims = readdirSync(paths.dir).filter((name) => name.startsWith("verdict-claim-"));
    expect(claims).toHaveLength(1);
    expect(readFileSync(join(paths.dir, claims[0]!), "utf8")).toBe("claimed");
    expect(unwrapErr(ingested).message).toContain(`its bytes stay at ${join(paths.dir, claims[0]!)}`);
    expect(await storedCurrent({ fakes, home, stores })).toBe("stored");
  });

  it("puts the claim back for the next reader when the store could not be reached — the write never happened", async () => {
    const { home, stores, fakes } = fixture();
    const paths = unwrap(reviewPaths({ askIdentity: ASK, home }));
    writeFileSync(paths.verdict, "claimed", "utf8");
    fakes.reviewVerdicts.failNext({ code: "storeUnavailable" });

    const ingested = await ingestWaitingVerdict({ askIdentity: ASK, home, turnRecords: stores.turnRecords });

    expect(unwrapErr(ingested).code).toBe("TURN_STORE_UNAVAILABLE");
    expect(readdirSync(paths.dir)).toStrictEqual(["verdict.json"]);
    expect(readFileSync(paths.verdict, "utf8")).toBe("claimed");
  });
});

describe("markReviewerReleased", () => {
  it("stamps the record so a later terminal reap knows the workspace is already gone", async () => {
    const { home, stores } = fixture();
    const turnRecords = stores.turnRecords;
    const record = recordIn({ home });
    await writeReview({ home, packet: "# packet", record, turnRecords });

    unwrap(await markReviewerReleased({ atIso: "2026-08-27T05:00:00.000Z", home, record, turnRecords }));

    expect(unwrap(await readReviewRecord({ askIdentity: ASK, home, turnRecords }))).toStrictEqual({
      ...record,
      releasedAt: "2026-08-27T05:00:00.000Z",
    });
  });

  it("creates nothing when no record is there — there is nothing left to say it about", async () => {
    const { home, stores } = fixture();
    const turnRecords = stores.turnRecords;
    unwrap(
      await markReviewerReleased({ atIso: "2026-08-27T05:00:00.000Z", home, record: recordIn({ home }), turnRecords }),
    );
    expect(unwrap(await readReviewRecord({ askIdentity: ASK, home, turnRecords }))).toBe(undefined);
  });

  it("refuses ONCE on a record another writer moved, and never retries the stamp", async () => {
    const { home, stores, fakes } = fixture();
    const turnRecords = stores.turnRecords;
    const record = recordIn({ home });
    await writeReview({ home, packet: "# packet", record, turnRecords });
    const before = fakes.reviewRecords.store.writes;
    fakes.reviewRecords.failNext({ code: "revisionConflict" });

    const stamped = await markReviewerReleased({ atIso: "2026-08-27T05:00:00.000Z", home, record, turnRecords });

    expect(unwrapErr(stamped)).toStrictEqual(
      TurnRecordErrors.revisionConflict({ key: ASK_KEY, register: "slack-review-records" }),
    );
    expect(fakes.reviewRecords.store.writes - before).toBe(1);
  });
});

describe("readVerdictFile", () => {
  it("is absent before the reviewer has written anything", async () => {
    const { home, stores } = fixture();
    const record = recordIn({ home });
    await writeReview({ home, packet: "# packet", record, turnRecords: stores.turnRecords });
    expect(await readVerdictFile({ home, record, turnRecords: stores.turnRecords })).toStrictEqual({ kind: "absent" });
  });

  it("INGESTS a verdict the reviewer dropped: present, the drop file gone, the row holding its bytes", async () => {
    const { home, stores } = fixture();
    const turnRecords = stores.turnRecords;
    const record = recordIn({ home });
    await writeReview({ home, packet: "# packet", record, turnRecords });
    const verdict = JSON.parse(verdictFor({ record })) as Record<string, unknown>;
    writeFileSync(record.verdictPath, verdictFor({ record }), "utf8");

    // `imageObservations` is absent on the file and present as `[]` on the parsed verdict: absence means the empty
    // list. See `ReviewVerdict.imageObservations`.
    expect(await readVerdictFile({ home, record, turnRecords })).toStrictEqual({
      kind: "present",
      verdict: { ...verdict, imageObservations: [] },
    });
    expect(existsSync(record.verdictPath)).toBe(false);
    expect(readdirSync(unwrap(reviewPaths({ askIdentity: ASK, home })).dir)).toStrictEqual(["packet.md"]);
    const row = unwrap(await turnRecords.reviews.readVerdict({ askKey: ASK_KEY, fileName: "verdict.json", home }));
    expect(row!.document).toBe(verdictFor({ record }));
  });

  it("is SUPERSEDED, never present, when a previous round's reviewer wrote the verdict", async () => {
    const { home, stores } = fixture();
    const record = recordIn({ home });
    await writeReview({ home, packet: "# packet", record, turnRecords: stores.turnRecords });
    const wroteIt = "reviewer workspace workspace:3 (id-workspace:3)";
    writeFileSync(record.verdictPath, verdictFor({ over: { reviewerSession: wroteIt }, record }), "utf8");
    const read = await readVerdictFile({ home, record, turnRecords: stores.turnRecords });
    expect(read.kind).toBe("superseded");
    expect((read as { kind: "superseded"; wroteIt: string }).wroteIt).toBe(wroteIt);
  });

  it("is invalid, with the parser's reason, when the stored bytes are not a verdict", async () => {
    const { home, stores } = fixture();
    const record = recordIn({ home });
    await writeReview({ home, packet: "# packet", record, turnRecords: stores.turnRecords });
    writeFileSync(record.verdictPath, JSON.stringify({ outcome: "fine" }), "utf8");
    const read = await readVerdictFile({ home, record, turnRecords: stores.turnRecords });
    expect(read.kind).toBe("invalid");
    expect((read as { kind: "invalid"; reason: string }).reason).toContain("answerDigest");
  });

  it("is INVALID, never absent, when a named pipe stands at the drop's verdict path — and returns instead of hanging", async () => {
    const { home, stores } = fixture();
    const record = recordIn({ home });
    await writeReview({ home, packet: "# packet", record, turnRecords: stores.turnRecords });
    execFileSync("mkfifo", [record.verdictPath]);

    const read = await readVerdictFile({ home, record, turnRecords: stores.turnRecords });
    expect(read.kind).toBe("invalid");
    expect((read as { kind: "invalid"; reason: string }).reason).toContain(NOT_REGULAR);
  });

  it("is INVALID, never absent, when the store cannot be reached", async () => {
    const { home, stores, fakes } = fixture();
    const record = recordIn({ home });
    await writeReview({ home, packet: "# packet", record, turnRecords: stores.turnRecords });
    fakes.reviewVerdicts.failNext({ code: "storeUnavailable" });
    const read = await readVerdictFile({ home, record, turnRecords: stores.turnRecords });
    expect(read).toStrictEqual({
      kind: "invalid",
      reason: `--verdict ${record.verdictPath}: ${
        TurnRecordErrors.storeUnavailable({
          doing: "be opened",
          reason: KEYED_FAKE_OUTAGE_REASON,
          register: "slack-review-verdicts",
        }).message
      }`,
    });
  });
});

describe("previousAnswerChanges", () => {
  const DIGEST = "sha256:" + "b".repeat(64);
  const ANSWER = { text: "the answer" };

  it("compares against the snapshot the previous verdict named when it reads", async () => {
    const { home, stores } = fixture();
    const turnRecords = stores.turnRecords;
    unwrap(await writeReviewedAnswer({ answer: ANSWER, askIdentity: ASK, digest: DIGEST, home, turnRecords }));
    expect(
      await previousAnswerChanges({
        answer: ANSWER,
        askIdentity: ASK,
        home,
        inherited: { settledDigest: DIGEST },
        turnRecords,
      }),
    ).toStrictEqual([]);
  });

  it("cannot tell when no snapshot under that digest is stored", async () => {
    const { home, stores } = fixture();
    expect(
      await previousAnswerChanges({
        answer: ANSWER,
        askIdentity: ASK,
        home,
        inherited: { settledDigest: DIGEST },
        turnRecords: stores.turnRecords,
      }),
    ).toBe(undefined);
  });
});
