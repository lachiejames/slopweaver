/**
 * The leaf both reading modes stand on: how a refusal is printed, and what `readReviewTruth` says when there
 * is no review on record at all, when the stored record will not decode, and when the store cannot be reached.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { turnCommandErrorLines } from "../../../../../cli/commands/turn/errors.js";
import { readReviewTruth, refuse } from "../../../../../cli/commands/turn/reviewCommon.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../../keyedRegisterFake.js";
import { inMemoryTurnStores } from "../../../../turnStoresFake.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function emptyHome(): string {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-review-common-"));
  dirs.push(home);
  return home;
}

describe("refuse", () => {
  it("hands back the exit code it was given, whatever the reasons were", () => {
    expect(refuse({ code: 7, errors: ["first reason", "second reason"] })).toBe(7);
  });

  it("hands back the code with no reasons at all — an empty list is not a success", () => {
    expect(refuse({ code: 2, errors: [] })).toBe(2);
  });
});

describe("readReviewTruth", () => {
  const askIdentity = { channel: "C1", messageTs: "1785000000.000100", threadTs: "1785000000.000100" };
  const RECORD_LOCATOR = "store:slack-review-records/C1-1785000000.000100";

  it("names the ask and the remedy when no review was ever opened for it", async () => {
    const { stores } = inMemoryTurnStores({ now: () => new Date("2026-10-01T00:00:00.000Z") });
    const read = await readReviewTruth({ askIdentity, home: emptyHome(), turnRecords: stores.turnRecords });
    expect(unwrapErr(read).code).toBe("REVIEW_NOT_OPEN");
    expect(turnCommandErrorLines({ error: unwrapErr(read) })).toEqual([
      "no review has been opened for C1/1785000000.000100 — run turn review with --answer first",
    ]);
  });

  it("says a record that will not read is unreadable, never that no review was opened", async () => {
    const home = emptyHome();
    const { fakes, stores } = inMemoryTurnStores({ now: () => new Date("2026-10-01T00:00:00.000Z") });
    unwrap(
      await fakes.reviewRecords.insertIfAbsent({ document: { channel: "C1" }, home, key: "C1-1785000000.000100" }),
    );

    const read = await readReviewTruth({ askIdentity, home, turnRecords: stores.turnRecords });

    expect(unwrapErr(read).code).toBe("REVIEW_RECORD_UNREADABLE");
    expect(unwrapErr(read).message).toContain(`the review record at ${RECORD_LOCATOR} is there but cannot be read`);
  });

  it("says a store that cannot be reached is unreadable too, never that no review was opened", async () => {
    const { fakes, stores } = inMemoryTurnStores({ now: () => new Date("2026-10-01T00:00:00.000Z") });
    fakes.reviewRecords.failNext({ code: "storeUnavailable" });

    const read = await readReviewTruth({ askIdentity, home: emptyHome(), turnRecords: stores.turnRecords });

    expect(unwrapErr(read).code).toBe("REVIEW_RECORD_UNREADABLE");
    expect(unwrapErr(read).message).toContain(KEYED_FAKE_OUTAGE_REASON);
  });
});
