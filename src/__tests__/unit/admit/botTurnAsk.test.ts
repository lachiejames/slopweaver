/**
 * `admit/botTurnAsk.ts` — which asks this Claude session is the dispatched worker for, read off turn stores the live
 * path's own ports wrote (the in-memory fakes, running the real store orchestration).
 */
import { afterEach, describe, expect, it } from "vitest";

import { botTurnAskForSession } from "../../../admit/botTurnAsk.js";
import { unwrap } from "../../../lib/result.js";
import { AskLedgerErrors } from "../../../live/ask/errors.js";
import { TurnRecordErrors } from "../../../live/turn/turnRecordErrors.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../keyedRegisterFake.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../ledgerFake.js";
import { inMemoryTurnStores } from "../../turnStoresFake.js";
import {
  dispatchAsk,
  dispatchAskInto,
  ENGINEER,
  freshHome,
  OWNER,
  removeHomes,
  WORKER_SESSION,
} from "./botTurnFixture.js";

const dirs: string[] = [];

afterEach(() => {
  removeHomes({ dirs });
});

const now = (): Date => new Date("2026-10-13T03:00:00.000Z");

describe("botTurnAskForSession", () => {
  it("reads an empty store as not a bot turn, rather than throwing", async () => {
    const home = freshHome({ dirs, ownerUserId: OWNER });
    const { stores } = inMemoryTurnStores({ now });

    expect(await botTurnAskForSession({ home, sessionId: WORKER_SESSION, stores })).toStrictEqual({
      kind: "not-bot-turn",
    });
  });

  it("holds when the ask ledger's store cannot be reached, never reading it as no bot turn", async () => {
    const home = freshHome({ dirs, ownerUserId: OWNER });
    const { stores, fakes } = inMemoryTurnStores({ now });
    await dispatchAskInto({
      announcedAs: WORKER_SESSION,
      asker: ENGINEER,
      home,
      messageTs: "1791000008.000100",
      stores,
    });
    fakes.asks.failNext({ code: "storeUnavailable" });

    expect(await botTurnAskForSession({ home, sessionId: WORKER_SESSION, stores })).toStrictEqual({
      kind: "unreadable",
      what: AskLedgerErrors.storeUnavailable({
        doing: "be opened",
        ledger: "slack-asks",
        reason: LEDGER_FAKE_OUTAGE_REASON,
      }).message,
    });
  });

  it("holds when the worker-session store cannot be reached, never reading it as no bot turn", async () => {
    const home = freshHome({ dirs, ownerUserId: OWNER });
    const { stores, fakes } = inMemoryTurnStores({ now });
    await dispatchAskInto({
      announcedAs: WORKER_SESSION,
      asker: ENGINEER,
      home,
      messageTs: "1791000009.000100",
      stores,
    });
    fakes.workerSessions.failNext({ code: "storeUnavailable" });

    expect(await botTurnAskForSession({ home, sessionId: WORKER_SESSION, stores })).toStrictEqual({
      kind: "unreadable",
      what: TurnRecordErrors.storeUnavailable({
        doing: "be opened",
        reason: KEYED_FAKE_OUTAGE_REASON,
        register: "slack-worker-sessions",
      }).message,
    });
  });

  it("holds a named worker on a torn ask-ledger line, and leaves a session no worker row names alone", async () => {
    const home = freshHome({ dirs, ownerUserId: OWNER });
    const { stores, fakes } = inMemoryTurnStores({ now });
    await dispatchAskInto({
      announcedAs: WORKER_SESSION,
      asker: ENGINEER,
      home,
      messageTs: "1791000010.000100",
      stores,
    });
    unwrap(await fakes.asks.append({ home, line: '{"kind":"dispatched","torn', stream: "", uniqueKey: undefined }));

    expect(await botTurnAskForSession({ home, sessionId: WORKER_SESSION, stores })).toStrictEqual({
      kind: "unreadable",
      what: "the slack-asks ledger line 3",
    });
    expect(await botTurnAskForSession({ home, sessionId: "the-owners-own-session", stores })).toStrictEqual({
      kind: "not-bot-turn",
    });
  });

  it("names the asker of the ask this session announced itself as the worker for", async () => {
    const home = freshHome({ dirs, ownerUserId: OWNER });
    const { stores } = inMemoryTurnStores({ now });
    await dispatchAskInto({
      announcedAs: WORKER_SESSION,
      asker: ENGINEER,
      home,
      messageTs: "1791000001.000100",
      stores,
    });

    expect(await botTurnAskForSession({ home, sessionId: WORKER_SESSION, stores })).toStrictEqual({
      asks: [{ askerUserId: ENGINEER, channel: "C0SYNDEPLOYS01", messageTs: "1791000001.000100", text: undefined }],
      kind: "bot-turn",
    });
  });

  it("reads a bot turn the retired live/slack files held, imported once", async () => {
    const home = freshHome({ dirs, ownerUserId: OWNER });
    const { stores } = inMemoryTurnStores({ now });
    dispatchAsk({ announcedAs: WORKER_SESSION, asker: ENGINEER, home, messageTs: "1791000006.000100" });

    expect(await botTurnAskForSession({ home, sessionId: WORKER_SESSION, stores })).toStrictEqual({
      asks: [{ askerUserId: ENGINEER, channel: "C0SYNDEPLOYS01", messageTs: "1791000006.000100", text: undefined }],
      kind: "bot-turn",
    });
  });

  it("does not claim another session's turn, nor one whose worker never announced itself", async () => {
    const home = freshHome({ dirs, ownerUserId: OWNER });
    const { stores } = inMemoryTurnStores({ now });
    await dispatchAskInto({
      announcedAs: "another-session",
      asker: ENGINEER,
      home,
      messageTs: "1791000002.000100",
      stores,
    });
    await dispatchAskInto({ announcedAs: undefined, asker: ENGINEER, home, messageTs: "1791000003.000100", stores });

    expect(await botTurnAskForSession({ home, sessionId: WORKER_SESSION, stores })).toStrictEqual({
      kind: "not-bot-turn",
    });
  });

  it("returns every ask one session holds, so a single colleague's ask among the owner's still counts", async () => {
    const home = freshHome({ dirs, ownerUserId: OWNER });
    const { stores } = inMemoryTurnStores({ now });
    await dispatchAskInto({ announcedAs: WORKER_SESSION, asker: OWNER, home, messageTs: "1791000004.000100", stores });
    await dispatchAskInto({
      announcedAs: WORKER_SESSION,
      asker: ENGINEER,
      home,
      messageTs: "1791000005.000100",
      stores,
    });

    expect(await botTurnAskForSession({ home, sessionId: WORKER_SESSION, stores })).toStrictEqual({
      asks: [
        { askerUserId: OWNER, channel: "C0SYNDEPLOYS01", messageTs: "1791000004.000100", text: undefined },
        { askerUserId: ENGINEER, channel: "C0SYNDEPLOYS01", messageTs: "1791000005.000100", text: undefined },
      ],
      kind: "bot-turn",
    });
  });
});
