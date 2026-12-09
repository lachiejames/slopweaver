/**
 * What the `fresh-visible-session` tier records — `cli/commands/turn/dispatchFreshRecords.ts`.
 *
 * The two properties here are the ones a LATER reader depends on, days after the dispatch call returned:
 * that a pickup which went unwitnessed is written as a state the sweep keeps tracking rather than as a
 * failure that ends the dispatch, and that an unjudgeable harness is never allowed to read as a phantom.
 * Both are recorded defects rather than hypotheticals — the module's own header carries their dates.
 *
 * The truth seam is a plain function passed in, never a mock; the lifecycle writes go to the in-memory ask
 * ledger and are read back through the same port, which is the round-trip the real verbs do.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { phantomReasonFor, recordDispatchUnwitnessed } from "../../../../../cli/commands/turn/dispatchFreshRecords.js";
import { unwrap } from "../../../../../lib/result.js";
import type { AskIdentity } from "../../../../../live/ask/identity.js";
import { type AskLifecycleEvent, parseAskLifecycleLog } from "../../../../../live/ask/lifecycle.js";
import { ensureCapturedAskLifecycle, readAskLifecycleText } from "../../../../../live/ask/store.js";
import type { TurnStores } from "../../../../../live/turn/ports.js";
import type { VisibleSessionTruth, VisibleSessionTruthCheck } from "../../../../../live/turn/sessionTruth.js";
import type { FreshVisibleSessionRef } from "../../../../../live/turn/tier.js";
import { inMemoryTurnStores } from "../../../../turnStoresFake.js";

const ASK: AskIdentity = { channel: "C0SYN000006", messageTs: "1789952379.135579", threadTs: "1789775392.910229" };

const SESSION: FreshVisibleSessionRef = {
  cwd: "/tmp/checkout",
  endpointHandle: "surface:161",
  endpointId: "id-surface:161",
  handle: "workspace:152",
  harness: "cmux",
  host: "claude-code",
  sessionId: "id-workspace:152",
};

/** A truth check that answers the same verdict for whatever session it is handed. */
function answering({ truth }: { truth: VisibleSessionTruth }): VisibleSessionTruthCheck {
  return () => Promise.resolve(truth);
}

const homes: string[] = [];
afterEach(() => {
  for (const dir of homes.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/**
 * A throwaway home and its in-memory stores, carrying this ask's `captured` row — what the fold keys every read
 * off.
 */
async function capturedHome(): Promise<{ home: string; stores: TurnStores }> {
  const home = mkdtempSync(join(tmpdir(), "slop-fresh-records-"));
  homes.push(home);
  const stores = inMemoryTurnStores({ now: () => new Date("2026-09-01T00:00:00.000Z") }).stores;
  unwrap(
    await ensureCapturedAskLifecycle({
      askIdentity: ASK,
      asks: stores.askLedgers.asks,
      home,
      surface: "channel",
      userId: "U0OWNER",
    }),
  );
  return { home, stores };
}

/** The ask lifecycle rows the store holds for a home, read back the way the fold reads them. */
async function lifecycleRows({
  home,
  stores,
}: {
  home: string;
  stores: TurnStores;
}): Promise<readonly AskLifecycleEvent[]> {
  const text = unwrap(await readAskLifecycleText({ asks: stores.askLedgers.asks, home }));
  return parseAskLifecycleLog({ text }).events;
}

/** The `reason` a lifecycle row carries, or `undefined` for a kind that carries none. */
function reasonOf({ row }: { row: AskLifecycleEvent }): string | undefined {
  return "reason" in row ? row.reason : undefined;
}

describe("phantomReasonFor", () => {
  it("answers the phantom's own reason when the harness says the session is empty", async () => {
    const reason = await phantomReasonFor({
      checkTruth: answering({
        truth: { kind: "phantom", reason: "workspace id-workspace:152 has no process tree", why: "host-exited" },
      }),
      session: SESSION,
    });

    expect(reason).toBe("workspace id-workspace:152 has no process tree");
  });

  it("answers undefined for a live session", async () => {
    const reason = await phantomReasonFor({ checkTruth: answering({ truth: { kind: "alive" } }), session: SESSION });

    expect(reason).toBe(undefined);
  });

  it("answers undefined for UNKNOWN too — a broken oracle never condemns a dispatch", async () => {
    const reason = await phantomReasonFor({
      checkTruth: answering({ truth: { kind: "unknown", reason: "cmux socket did not answer" } }),
      session: SESSION,
    });

    expect(reason).toBe(undefined);
  });
});

describe("recordDispatchUnwitnessed", () => {
  it("writes a NON-terminal row naming the workspace, and saying the line was not re-sent", async () => {
    const { home, stores } = await capturedHome();

    unwrap(await recordDispatchUnwitnessed({ askIdentity: ASK, home, session: SESSION, stores }));

    const rows = await lifecycleRows({ home, stores });
    expect(rows.map((row) => row.kind)).toEqual(["captured", "dispatch-unwitnessed"]);
    expect(reasonOf({ row: rows[1]! })).toBe(
      "the pickup command was sent into workspace workspace:152 and nothing witnessed it arriving — it was " +
        "NOT re-sent, and the worker is treated as running until a sweep proves otherwise",
    );
  });

  it("names an app session as an app session, never as a workspace", async () => {
    const { home, stores } = await capturedHome();

    unwrap(
      await recordDispatchUnwitnessed({
        askIdentity: ASK,
        home,
        session: { handle: "app:abc-1", harness: "app" },
        stores,
      }),
    );

    expect(reasonOf({ row: (await lifecycleRows({ home, stores }))[1]! })).toBe(
      "the pickup command was sent into app session app:abc-1 and nothing witnessed it arriving — it was " +
        "NOT re-sent, and the worker is treated as running until a sweep proves otherwise",
    );
  });
});
