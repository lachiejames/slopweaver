/**
 * The app witness for a Codex writer: one app list read and one ledger read, each failing CLOSED. The transport and the
 * ledger text are plain fakes passed in — seams, never mocks.
 */
import { describe, expect, it } from "vitest";

import type { RunWriter } from "../../../handover/runOwner.js";
import { ledgerCloseOf, readCodexAppWitnessThrough } from "../../../handover/writerLivenessRead.js";
import { err, ok, type Result } from "../../../lib/result.js";
import type { AppHarnessRequest, AppHarnessResponse } from "../../../sessionHarness/appProtocol.js";
import type { AppTransport, AppTransportFailure } from "../../../sessionHarness/appSocketTransport.js";

const APP_ID = "00000000-0000-4000-8000-0000000000c1";

/** A Codex writer bound to the app dispatch {@link APP_ID}. */
const BOUND: RunWriter = {
  appSessionId: APP_ID,
  atIso: "2026-12-04T06:12:59.315Z",
  host: "codex",
  pid: 4602,
  sessionId: "00000000-0000-7000-8000-0000000000c2",
  worktree: "/wt",
};

/** The app's snapshot of {@link APP_ID}. */
const SNAPSHOT = {
  directory: "/work/acme",
  handle: `app:${APP_ID}`,
  ledgerKey: "abc-1",
  openedAtIso: "2026-12-04T06:12:33.000Z",
  sessionId: APP_ID,
  state: "idle",
  title: "abc-1",
  vendor: "codex",
} as const;

/** The spawn line an app launch writes for {@link APP_ID}. */
const SPAWNED = JSON.stringify({
  branch: "abc-1",
  cwd: "/wt",
  harness: "app",
  kind: "spawned",
  openedBy: "open",
  schemaVersion: 1,
  sessionId: APP_ID,
  sessionKey: "abc-1",
  surfaceRef: `app:${APP_ID}`,
  tsIso: "2026-12-04T06:12:33.092Z",
  workspaceId: APP_ID,
  workspaceRef: `app:${APP_ID}`,
});

/** The close line naming {@link APP_ID} by its ref only, as a close of an app row reads. */
const CLOSED = JSON.stringify({
  kind: "closed",
  schemaVersion: 1,
  sessionKey: "abc-1",
  tsIso: "2026-12-04T06:30:34.579Z",
  workspaceRef: `app:${APP_ID}`,
});

/**
 * A transport answering one scripted outcome, and the requests it was handed.
 *
 * @returns the transport and its request log
 */
function answering({ answer }: { answer: Result<AppHarnessResponse, AppTransportFailure> }): {
  transport: AppTransport;
  asked: AppHarnessRequest[];
} {
  const asked: AppHarnessRequest[] = [];
  // eslint-disable-next-line @typescript-eslint/require-await -- the seam's contract is async; this fake has nothing to await
  const transport: AppTransport = async ({ request }) => {
    asked.push(request);
    return answer;
  };
  return { asked, transport };
}

describe("ledgerCloseOf", () => {
  it("reads the close naming the app session by its ref", () => {
    expect(ledgerCloseOf({ appSessionId: APP_ID, text: ok(`${SPAWNED}\n${CLOSED}\n`) })).toStrictEqual({
      known: true,
      value: "2026-12-04T06:30:34.579Z",
    });
  });

  it("reads no close when a later resume reopened the session", () => {
    const resumed = JSON.stringify({
      kind: "resumed",
      schemaVersion: 1,
      sessionId: APP_ID,
      sessionKey: "abc-1",
      tsIso: "2026-12-04T06:40:00.000Z",
    });

    expect(ledgerCloseOf({ appSessionId: APP_ID, text: ok(`${SPAWNED}\n${CLOSED}\n${resumed}\n`) })).toStrictEqual({
      known: true,
      value: undefined,
    });
  });

  it("counts no whole-key close that names neither the session nor its ref", () => {
    const bare = JSON.stringify({
      kind: "closed",
      schemaVersion: 1,
      sessionKey: "abc-1",
      tsIso: "2026-12-04T07:00:00Z",
    });

    expect(ledgerCloseOf({ appSessionId: APP_ID, text: ok(`${SPAWNED}\n${bare}\n`) })).toStrictEqual({
      known: true,
      value: undefined,
    });
  });

  it("cannot answer over a ledger carrying one line this build could not decode", () => {
    expect(ledgerCloseOf({ appSessionId: APP_ID, text: ok(`${SPAWNED}\n{not json\n${CLOSED}\n`) })).toStrictEqual({
      known: false,
      why: "the session ledger has 1 line(s) this build could not decode (line 2)",
    });
  });

  it("cannot answer when the ledger did not read", () => {
    expect(
      ledgerCloseOf({ appSessionId: APP_ID, text: err(["the session ledger did not read (EACCES)"]) }),
    ).toStrictEqual({ known: false, why: "the session ledger did not read (EACCES)" });
  });
});

describe("readCodexAppWitnessThrough", () => {
  it("reads an answered list lacking the session as not hosted, beside the ledger's close", async () => {
    const { asked, transport } = answering({ answer: ok({ kind: "sessions", sessions: [] }) });

    const witness = await readCodexAppWitnessThrough({
      readLedgerText: () => ok(`${SPAWNED}\n${CLOSED}\n`),
      transport,
      writer: BOUND,
    });

    expect(asked).toStrictEqual([{ kind: "list" }]);
    expect(witness).toStrictEqual({
      appSessionId: APP_ID,
      closedAtIso: { known: true, value: "2026-12-04T06:30:34.579Z" },
      hosted: { known: true, value: false },
      kind: "read",
    });
  });

  it("reads a closed snapshot as not hosted, and an idle one as hosted", async () => {
    const closed = answering({ answer: ok({ kind: "sessions", sessions: [{ ...SNAPSHOT, state: "closed" }] }) });
    const idle = answering({ answer: ok({ kind: "sessions", sessions: [SNAPSHOT] }) });

    const goneWitness = await readCodexAppWitnessThrough({
      readLedgerText: () => ok(""),
      transport: closed.transport,
      writer: BOUND,
    });
    const idleWitness = await readCodexAppWitnessThrough({
      readLedgerText: () => ok(""),
      transport: idle.transport,
      writer: BOUND,
    });

    expect(goneWitness).toMatchObject({ hosted: { known: true, value: false } });
    expect(idleWitness).toMatchObject({ hosted: { known: true, value: true } });
  });

  it("reads an unreachable app as unmeasurable, never as not hosted", async () => {
    const { transport } = answering({
      answer: err({ causeCode: "ENOENT", kind: "unreachable", message: "not serving" }),
    });

    const witness = await readCodexAppWitnessThrough({ readLedgerText: () => ok(""), transport, writer: BOUND });

    expect(witness).toMatchObject({ hosted: { known: false }, kind: "read" });
  });

  it("opens no socket for a writer bound to no app dispatch", async () => {
    const { asked, transport } = answering({ answer: ok({ kind: "sessions", sessions: [] }) });
    const unbound: RunWriter = {
      atIso: BOUND.atIso,
      host: "codex",
      pid: BOUND.pid,
      sessionId: BOUND.sessionId,
      worktree: BOUND.worktree,
    };

    const witness = await readCodexAppWitnessThrough({ readLedgerText: () => ok(""), transport, writer: unbound });

    expect(asked).toStrictEqual([]);
    expect(witness).toStrictEqual({
      kind: "not-read",
      why: "a writer bound to no desktop-app dispatch does not read the desktop app's witness of a Codex writer",
    });
  });
});
