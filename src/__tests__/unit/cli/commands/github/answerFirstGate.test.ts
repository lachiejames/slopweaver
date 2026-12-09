/**
 * The creation door's answer-first gate — `cli/commands/github/answerFirstGate.ts`.
 *
 * Over the in-memory turn stores (`src/__tests__/turnStoresFake.ts`), which run the real store orchestration: the
 * gate's whole job is to read what two other processes wrote — the ask ledger and the worker-session row — and
 * generation-binding is a comparison against the dispatch record in the same store. The rule itself is pure and
 * tested against plain values in `live/turn/answerFirst.test.ts`; what these cases pin is the PROJECTION off the
 * store and the refusal the door actually prints.
 *
 * The refusal case asserts the hatch's own token, not just that some lines came out. A gate that refused
 * without printing the override would be the exact defect `error-handling.md` measured across 29 sites.
 */
// register-class: tooling-shipped-before-the-public-ask-was-answered (docs/recurring-failure-register/bindings.md)
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { answerFirstAsksFrom, answerFirstGateRefusedOver } from "../../../../../cli/commands/github/answerFirstGate.js";
import { unwrap } from "../../../../../lib/result.js";
import { AskLedgerErrors } from "../../../../../live/ask/errors.js";
import type { FreshDispatchRecord } from "../../../../../live/turn/dispatch.js";
import type { TurnStores } from "../../../../../live/turn/ports.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../../ledgerFake.js";
import { inMemoryTurnStores } from "../../../../turnStoresFake.js";

/** The owner's own `#dev-alerts` ask, which is the turn this gate exists for. */
const ASK = { channel: "C0SYN000006", messageTs: "1789952379.135579", threadTs: "1789952379.135579" };

const LEASE = "2026-09-21T04:39:36.000Z";
const WORKER_SESSION = "a0000036-0000-4000-8000-000000000039";
const AT_THE_PUSH = "2026-09-21T02:56:00.000Z";

/** The env of the worker session itself — Claude Code's own session variable is what names it. */
const WORKER_ENV = { CLAUDE_CODE_SESSION_ID: WORKER_SESSION };

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh home and its own empty turn stores. */
const fresh = (): { readonly home: string } & ReturnType<typeof inMemoryTurnStores> => {
  const home = mkdtempSync(join(tmpdir(), "answer-first-"));
  fixtureDirs.push(home);
  return { home, ...inMemoryTurnStores({ now: () => new Date(AT_THE_PUSH) }) };
};

const dispatchRecord = (): FreshDispatchRecord => ({
  askPermalink: "https://example.slack.com/archives/C0SYN000006/p1789952379135579",
  briefPath: "/tmp/brief.json",
  channel: ASK.channel,
  decision: {
    confidence: "high",
    needs: [],
    rationale: "a live investigation is needed",
    response: "respond",
    schemaVersion: 1,
    tier: "fresh-visible-session",
    truthMode: "none",
  },
  dispatchId: "d-291-9x",
  execution: { mode: "continuous-drain", supervisorHost: "claude-code" },
  leaseExpiresAt: LEASE,
  messageTs: ASK.messageTs,
  schemaVersion: 4,
  session: {
    cwd: "/tmp/checkout",
    endpointHandle: "surface:1",
    endpointId: "s-1",
    handle: "workspace:206",
    harness: "cmux",
    host: "claude-code",
    sessionId: "w-206",
    sessionName: "ask-worker",
  },
  threadTs: ASK.threadTs,
});

/** Capture and dispatch this ask on the given surface, exactly as the live path writes it. */
const dispatchFor = async ({
  home,
  stores,
  surface,
}: {
  home: string;
  stores: TurnStores;
  surface: "channel" | "dm";
}): Promise<void> => {
  const record = dispatchRecord();
  // The captured event is appended by hand rather than through `ensureCapturedAskLifecycle`, which stamps
  // the WALL clock: the elapsed clause in the refusal is measured from this instant, so pinning it is what
  // makes "open 17m" an assertion about the gate rather than about the day the suite runs.
  const asks = stores.askLedgers.asks;
  unwrap(
    await asks.append({
      event: { ...ASK, kind: "captured", surface, tsIso: "2026-09-21T02:38:28.000Z", userId: "U0OWNER" },
      home,
    }),
  );
  unwrap(
    await asks.append({
      event: {
        ...ASK,
        decision: record.decision,
        kind: "dispatched",
        leaseExpiresAt: LEASE,
        tier: "fresh-visible-session",
        tsIso: "2026-09-21T02:39:36.000Z",
      },
      home,
    }),
  );
  unwrap(await stores.turnRecords.dispatches.write({ home, record }));
};

/** The record `turn resume` writes when the worker announces which visible session it is. */
const announceWorker = async ({ home, stores }: { home: string; stores: TurnStores }): Promise<void> => {
  unwrap(
    await stores.turnRecords.workerSessions.write({
      home,
      identity: ASK,
      record: {
        cwd: "/tmp/checkout",
        host: "claude-code",
        leaseExpiresAt: LEASE,
        recordedAtIso: "2026-09-21T02:40:00.000Z",
        sessionId: WORKER_SESSION,
      },
    }),
  );
};

/** Record the ask answered, which ends its dispatch. */
const answer = async ({ home, stores }: { home: string; stores: TurnStores }): Promise<void> => {
  unwrap(
    await stores.askLedgers.asks.append({
      event: { ...ASK, answerTs: "1789962000.000100", kind: "answered", tsIso: "2026-09-21T05:16:50.000Z" },
      home,
    }),
  );
};

/** A home holding the owner's public ask, dispatched to an announced worker. */
const dispatchedPublicAsk = async (): Promise<ReturnType<typeof fresh>> => {
  const made = fresh();
  await dispatchFor({ home: made.home, stores: made.stores, surface: "channel" });
  await announceWorker({ home: made.home, stores: made.stores });
  return made;
};

/** Run the gate, collecting whatever it printed. */
const runGate = async ({
  env,
  home,
  stores,
}: {
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  stores: TurnStores;
}): Promise<{ readonly refused: boolean; readonly lines: string[] }> => {
  const lines: string[] = [];
  const refused = await answerFirstGateRefusedOver({
    env,
    home,
    nowIso: AT_THE_PUSH,
    openStores: () => stores,
    out: ({ line }) => {
      lines.push(line);
    },
  });
  return { lines, refused };
};

describe("answerFirstAsksFrom — the projection off the store", () => {
  it("reads an empty store as no asks at all, rather than throwing", async () => {
    const { home, stores } = fresh();

    expect(unwrap(await answerFirstAsksFrom({ home, stores }))).toEqual([]);
  });

  it("carries the surface, the capture instant and the announced worker session for a live dispatch", async () => {
    const { home, stores } = await dispatchedPublicAsk();

    const asks = unwrap(await answerFirstAsksFrom({ home, stores }));

    expect(asks.length).toBe(1);
    expect(asks[0]!.channel).toBe("C0SYN000006");
    expect(asks[0]!.messageTs).toBe("1789952379.135579");
    expect(asks[0]!.surface).toBe("channel");
    expect(asks[0]!.dispatched).toBe(true);
    expect(asks[0]!.workerSessionId).toBe(WORKER_SESSION);
  });

  it("carries no worker session for an ask whose dispatch a terminal already superseded", async () => {
    const { home, stores } = await dispatchedPublicAsk();
    await answer({ home, stores });

    const asks = unwrap(await answerFirstAsksFrom({ home, stores }));

    expect(asks[0]!.dispatched).toBe(false);
    expect(asks[0]!.workerSessionId).toBeUndefined();
  });
});

describe("answerFirstGateRefused — the refusal", () => {
  it("REFUSES the worker holding an unanswered public ask, naming it and how long it has been open", async () => {
    const { home, stores } = await dispatchedPublicAsk();

    const { lines, refused } = await runGate({ env: WORKER_ENV, home, stores });

    expect(refused).toBe(true);
    const printed = lines.join("\n");
    expect(printed).toContain("this session is the dispatched worker for C0SYN000006/1789952379.135579, open 17m");
    expect(printed).toContain("with no answer posted yet");
  });

  it("prints the override token, which is the thing a bare block leaves out", async () => {
    const { home, stores } = await dispatchedPublicAsk();

    expect((await runGate({ env: WORKER_ENV, home, stores })).lines.join("\n")).toContain(
      "SLOPWEAVER_ALLOW_ANSWER_FIRST=1",
    );
  });

  it("tells the worker what to do instead, rather than only what it may not do", async () => {
    const { home, stores } = await dispatchedPublicAsk();

    expect((await runGate({ env: WORKER_ENV, home, stores })).lines.join("\n")).toContain("Post the answer first");
  });

  it("REFUSES through the hatch row when the ask ledger's store cannot be reached, naming the outage", async () => {
    const { home, stores, fakes } = await dispatchedPublicAsk();
    fakes.asks.failNext({ code: "storeUnavailable" });

    const { lines, refused } = await runGate({ env: WORKER_ENV, home, stores });

    expect(refused).toBe(true);
    const printed = lines.join("\n");
    expect(printed).toContain(
      AskLedgerErrors.storeUnavailable({ doing: "be opened", ledger: "slack-asks", reason: LEDGER_FAKE_OUTAGE_REASON })
        .message,
    );
    expect(printed).toContain("SLOPWEAVER_ALLOW_ANSWER_FIRST=1");
  });
});

describe("answerFirstGateRefused — what it must let through", () => {
  it("passes a store that has never captured an ask, printing nothing", async () => {
    const { home, stores } = fresh();

    const { lines, refused } = await runGate({ env: WORKER_ENV, home, stores });

    expect(refused).toBe(false);
    expect(lines).toEqual([]);
  });

  it("passes a DM, because the public audience is the criterion", async () => {
    const { home, stores } = fresh();
    await dispatchFor({ home, stores, surface: "dm" });
    await announceWorker({ home, stores });

    expect((await runGate({ env: WORKER_ENV, home, stores })).refused).toBe(false);
  });

  it("passes a session that is not the worker", async () => {
    const { home, stores } = await dispatchedPublicAsk();

    expect((await runGate({ env: { CLAUDE_CODE_SESSION_ID: "some-other-session" }, home, stores })).refused).toBe(
      false,
    );
  });

  it("passes when the ask has been answered, which is the ordinary way past this gate", async () => {
    const { home, stores } = await dispatchedPublicAsk();
    await answer({ home, stores });

    expect((await runGate({ env: WORKER_ENV, home, stores })).refused).toBe(false);
  });

  it("passes when the hatch is open, says nothing, and opens no store — even one that is down", async () => {
    const { home, stores, fakes } = await dispatchedPublicAsk();
    fakes.asks.failNext({ code: "storeUnavailable" });

    const { lines, refused } = await runGate({
      env: { ...WORKER_ENV, SLOPWEAVER_ALLOW_ANSWER_FIRST: "1" },
      home,
      stores,
    });

    expect(refused).toBe(false);
    expect(lines).toEqual([]);
  });

  it("passes a process that cannot name its own session at all", async () => {
    const { home, stores } = await dispatchedPublicAsk();

    expect((await runGate({ env: {}, home, stores })).refused).toBe(false);
  });
});
