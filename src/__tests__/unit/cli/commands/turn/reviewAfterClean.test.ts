/**
 * `reviewAfterCleanRefusal` — a round after a CLEAN one is refused with the code diff of the two answer files,
 * never booted. The diff is read back from the reviewed-answer snapshot the store holds (an in-memory fake here),
 * and the refusal names the drop path that snapshot is materialised at.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { reviewAfterCleanRefusal } from "../../../../../cli/commands/turn/reviewAfterClean.js";
import { unwrap } from "../../../../../lib/result.js";
import type { TurnRecordPorts } from "../../../../../live/turn/ports.js";
import { reviewPaths } from "../../../../../live/turn/reviewDrop.js";
import { writeReviewedAnswer } from "../../../../../live/turn/reviewStore.js";
import { inMemoryTurnStores } from "../../../../turnStoresFake.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const ASK = { channel: "C1", messageTs: "1789443736.519609", threadTs: "1789443736.519609" };
const DIGEST = "sha256:" + "b".repeat(64);
const REVIEWED = { body: ["the pool exhausted at 14:02"], lead: "The staging pool exhausted" };
const TIDIED = { body: ["the pool exhausted at 14:02"], lead: "The staging pool ran out" };

/** A home and its store holding the answer round 1 reviewed, keyed by the digest its clean verdict bound. */
async function homeWithReviewedAnswer(): Promise<{ readonly home: string; readonly turnRecords: TurnRecordPorts }> {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-after-clean-"));
  dirs.push(home);
  const turnRecords = inMemoryTurnStores({ now: () => new Date("2026-09-15T00:00:00.000Z") }).stores.turnRecords;
  unwrap(await writeReviewedAnswer({ answer: REVIEWED, askIdentity: ASK, digest: DIGEST, home, turnRecords }));
  return { home, turnRecords };
}

describe("reviewAfterCleanRefusal", () => {
  it("refuses a round after a clean one, naming what moved and the file to post", async () => {
    const world = await homeWithReviewedAnswer();
    const lines = await reviewAfterCleanRefusal({
      ...world,
      answer: TIDIED,
      askIdentity: ASK,
      env: {},
      inherited: { previousOutcome: "clean", round: 2, settledDigest: DIGEST },
    });
    const text = lines.join("\n");

    expect(lines[0]).toBe(`round 1 of review for this ask came back CLEAN, bound to ${DIGEST}.`);
    expect(text).toContain("- `/lead` — changed");
    expect(text).toContain(
      join(
        unwrap(reviewPaths({ askIdentity: ASK, home: world.home })).dir,
        `answer-reviewed-sha256-${"b".repeat(64)}.json`,
      ),
    );
    expect(text).toContain("slopweaver turn review --answer blocked because the previous reviewer round");
    expect(text).toContain("SLOPWEAVER_ALLOW_REVIEW_AFTER_CLEAN=1");
  });

  it("opens the round when the previous one was not clean", async () => {
    const world = await homeWithReviewedAnswer();

    expect(
      await reviewAfterCleanRefusal({
        ...world,
        answer: TIDIED,
        askIdentity: ASK,
        env: {},
        inherited: { previousOutcome: "broken", round: 2, settledDigest: DIGEST },
      }),
    ).toStrictEqual([]);
  });

  it("opens round 1, which has no previous outcome", async () => {
    const world = await homeWithReviewedAnswer();

    expect(
      await reviewAfterCleanRefusal({
        ...world,
        answer: TIDIED,
        askIdentity: ASK,
        env: {},
        inherited: { previousOutcome: undefined, round: 1, settledDigest: undefined },
      }),
    ).toStrictEqual([]);
  });

  it("opens the round when the hatch is set — a low claim that is materially wrong", async () => {
    const world = await homeWithReviewedAnswer();

    expect(
      await reviewAfterCleanRefusal({
        ...world,
        answer: TIDIED,
        askIdentity: ASK,
        env: { SLOPWEAVER_ALLOW_REVIEW_AFTER_CLEAN: "1" },
        inherited: { previousOutcome: "clean", round: 2, settledDigest: DIGEST },
      }),
    ).toStrictEqual([]);
  });
});
