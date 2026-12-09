/**
 * The reads every `turn resume` mode opens on, and the FINISH mode's own entrance, driven directly over a
 * dispatched home's in-memory stores — the verb-level cases are in `./finish.test.ts` and `./loadRun.test.ts`.
 */
import { afterEach, describe, expect, it } from "vitest";

import { runFinish } from "../../../../../../cli/commands/turn/resumeFinish.js";
import { currentRecordOrReason, firstAnswerOf } from "../../../../../../cli/commands/turn/resumeReads.js";
import { EXIT_ERROR } from "../../../../../../cli/exitCodes.js";
import { unwrap, unwrapErr } from "../../../../../../lib/result.js";
import { noDispatchRecordReason } from "../../../../../../live/turn/dispatchStore.js";
import { removeFixtureDirs, storesFor } from "../dispatch/harness.js";
import { ASK_IDENTITY, DISPATCH_ID } from "./fixtures.js";
import { currentMarker, dispatchedFixture } from "./harness.js";

afterEach(removeFixtureDirs);

describe("the reads every resume mode opens on", () => {
  it("names the absent-record reason, word for word, for a dispatch whose record was never written", async () => {
    const { home } = await dispatchedFixture();
    const stores = storesFor({ home });
    const expected = unwrap(
      await noDispatchRecordReason({ askIdentity: ASK_IDENTITY, home, turnRecords: stores.turnRecords }),
    );

    const read = await currentRecordOrReason({
      askIdentity: ASK_IDENTITY,
      context: { dispatchId: DISPATCH_ID, home, stores },
    });

    expect(unwrapErr(read)).toBe(expected);
  });

  it("reads no first answer for an ask that has posted none", async () => {
    const { home } = await dispatchedFixture();

    const read = await firstAnswerOf({
      askIdentity: ASK_IDENTITY,
      context: { dispatchId: DISPATCH_ID, home, stores: storesFor({ home }) },
    });

    expect(unwrap(read)).toBe(undefined);
  });
});

describe("runFinish's entrance", () => {
  it("refuses a token this build never minted, and records no marker", async () => {
    const { home, briefPath } = await dispatchedFixture();

    const code = await runFinish({
      answerPath: briefPath,
      context: { dispatchId: "not-a-dispatch-token", home, stores: storesFor({ home }) },
      editReason: undefined,
    });

    expect(code).toBe(EXIT_ERROR);
    expect(await currentMarker({ home })).toBe(undefined);
  });
});
