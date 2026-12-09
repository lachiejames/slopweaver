/**
 * `reflect brief`'s read of the stored review verdicts: grouped by ask, each joined to its standing record's spawn
 * instant, over the review port's in-memory fakes — and a store outage is the outage, never "no verdicts".
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import { TurnRecordErrors } from "../../../live/turn/turnRecordErrors.js";
import { readReviewVerdictsForReflect } from "../../../reflect/reviewVerdicts.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../keyedRegisterFake.js";
import { inMemoryTurnStores } from "../../turnStoresFake.js";
import { RECORD } from "../live/turn/review/harness.js";

const NOW = new Date("2026-08-27T00:00:00.000Z");
const ASK = "C1-1785000000.000100";

describe("readReviewVerdictsForReflect", () => {
  const homes: string[] = [];
  const freshHome = (): string => {
    const home = mkdtempSync(join(tmpdir(), "sw-reflect-reviews-"));
    homes.push(home);
    return home;
  };
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });

  it("groups every stored verdict under its ask and dates the ask by its standing record", async () => {
    const home = freshHome();
    const { stores } = inMemoryTurnStores({ now: () => NOW });
    const reviews = stores.turnRecords.reviews;
    unwrap(await reviews.writeRecord({ home, record: RECORD }));
    unwrap(await reviews.insertVerdict({ askKey: ASK, fileName: "verdict.json", home, text: "{}" }));
    unwrap(await reviews.insertVerdict({ askKey: "C2-1785000000.000200", fileName: "verdict.json", home, text: "[]" }));
    const read = unwrap(await readReviewVerdictsForReflect({ home, reviews }));
    expect(read).toEqual([
      { ask: ASK, spawnedAt: "2026-08-25T00:00:00.000Z", verdicts: [{ fileName: "verdict.json", text: "{}" }] },
      { ask: "C2-1785000000.000200", spawnedAt: "", verdicts: [{ fileName: "verdict.json", text: "[]" }] },
    ]);
  });

  it("imports the retired review directories once, verdicts and record both", async () => {
    const home = freshHome();
    const dir = join(home, "live", "slack", "reviews", ASK);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "record.json"), JSON.stringify(RECORD));
    writeFileSync(join(dir, "verdict-superseded-workspace-9-2026-08-25T00-00-00-000Z.json"), "{\"claims\":[]}");
    const { stores } = inMemoryTurnStores({ now: () => NOW });
    const first = unwrap(await readReviewVerdictsForReflect({ home, reviews: stores.turnRecords.reviews }));
    writeFileSync(join(dir, "verdict.json"), "written after the import");
    const second = unwrap(await readReviewVerdictsForReflect({ home, reviews: stores.turnRecords.reviews }));
    const expected = [
      {
        ask: ASK,
        spawnedAt: "2026-08-25T00:00:00.000Z",
        verdicts: [{ fileName: "verdict-superseded-workspace-9-2026-08-25T00-00-00-000Z.json", text: "{\"claims\":[]}" }],
      },
    ];
    expect(first).toEqual(expected);
    expect(second).toEqual(expected);
  });

  it("refuses with the store's outage and never reads the retired directory", async () => {
    const home = freshHome();
    const dir = join(home, "live", "slack", "reviews", ASK);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "verdict.json"), "a retired verdict the outage must not surface");
    const { stores, fakes } = inMemoryTurnStores({ now: () => NOW });
    fakes.reviewVerdicts.failNext({ code: "storeUnavailable" });
    const read = await readReviewVerdictsForReflect({ home, reviews: stores.turnRecords.reviews });
    expect(unwrapErr(read)).toEqual(
      TurnRecordErrors.storeUnavailable({
        doing: "be opened",
        reason: KEYED_FAKE_OUTAGE_REASON,
        register: "slack-review-verdicts",
      }),
    );
    expect(fakes.reviewVerdicts.store.marker).toBe(undefined);
  });
});
