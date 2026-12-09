/*
 * `turn answer --dispatch` and the dispatch generation: a durable record left over from a PRIOR re-dispatch of the
 * same ask is refused before cmux is ever touched.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT_ERROR } from "../../../../../../cli/exitCodes.js";
import { unwrap } from "../../../../../../lib/result.js";
import { askIdentityOf } from "../../../../../../live/ask/identity.js";
import { dispatchIdOf } from "../../../../../../live/turn/dispatch.js";
import {
  appendIn,
  captureIn,
  DECISION,
  FULL_BRIEF,
  fixtureDirs,
  removeFixtureDirs,
  runTurnAnswer,
  storesFor,
} from "./harness.js";

afterEach(removeFixtureDirs);

/**
 * `turn answer --dispatch <id>` reads its decision from the DURABLE dispatch record, never a `--decision`
 * flag — but that record itself can be left over from a PRIOR re-dispatch generation of the same ask (a
 * lease-expired fresh-visible-session, re-judged and re-dispatched under a different decision). This must
 * refuse before ever touching cmux, the same as `turn dispatch --poll`/`--sweep` already do.
 */
describe("turn answer — --dispatch mode generation binding", () => {
  it("refuses (never touching cmux) when the durable record belongs to a PRIOR dispatch generation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "slopweaver-turn-answer-dispatch-generation-"));
    fixtureDirs.push(dir);
    // A realistic (not toy) timestamp — the dispatch record's own askPermalink must round-trip through the
    // real Slack-permalink parser, which refuses anything shorter than a genuine Slack ts.
    const brief = {
      ...FULL_BRIEF,
      messageTs: "1785000000.000100",
      threadTs: "1785000000.000100",
      userId: "U0OWNER",
    };
    const briefPath = join(dir, "brief.json");
    writeFileSync(briefPath, JSON.stringify(brief), "utf8");

    const askIdentity = askIdentityOf({ source: brief });
    const dispatchId = dispatchIdOf({ askIdentity });
    await captureIn({ askIdentity, home: dir, surface: "channel" });
    // The CURRENT generation's lease — what a live re-dispatch would have just appended.
    await appendIn({
      event: {
        ...askIdentity,
        decision: DECISION,
        kind: "dispatched",
        leaseExpiresAt: "2099-01-01T00:00:00.000Z",
        tier: "fresh-visible-session",
        tsIso: "2026-08-13T00:00:00.000Z",
      },
      home: dir,
    });
    // A STALE record left over from a PRIOR generation — a different lease, an unreachable fake locator.
    const written = await storesFor({ home: dir }).turnRecords.dispatches.write({
      home: dir,
      record: {
        ...askIdentity,
        askPermalink: "https://example.slack.com/archives/C1/p1785000000000100",
        briefPath,
        decision: DECISION,
        dispatchId,
        execution: { mode: "single-turn", supervisorHost: "claude-code" },
        leaseExpiresAt: "2020-01-01T00:00:00.000Z",
        schemaVersion: 4,
        session: {
          endpointHandle: "prior-generation-surface",
          endpointId: "id-prior-generation-surface",
          handle: "prior-generation-workspace",
          harness: "cmux",
          host: "claude-code",
          sessionId: "id-prior-generation-workspace",
        },
      },
    });
    unwrap(written);

    const code = await runTurnAnswer(["node", "slopweaver", "turn", "answer", "--dispatch", dispatchId, "--home", dir]);

    expect(code).toBe(EXIT_ERROR);
  });
});
