/**
 * `handover start`'s app transcript binding, its effectful shell driven over plain fakes: the detection, the app's
 * transport (a scripted function recording what it was asked — a seam, not a mock), the ledger text, the append and
 * the printer. Every path resolves; a refusal is one printed line and no append.
 */
import { describe, expect, it } from "vitest";

import {
  type AppTranscriptBindingDeps,
  bindAppTranscriptOver,
} from "../../../../../cli/commands/handover/appTranscriptBinding.js";
import { err, ok, type Result } from "../../../../../lib/result.js";
import {
  APP_SESSION_ID_ENV,
  type AppHarnessRequest,
  type AppHarnessResponse,
} from "../../../../../sessionHarness/appProtocol.js";
import type { AppTransportFailure } from "../../../../../sessionHarness/appSocketTransport.js";
import { APP_TRANSCRIPT_BINDING_NOTE } from "../../../../../sessions/appTranscriptBinding.js";
import { type SessionEvent, sessionEventLine } from "../../../../../sessions/session.js";
import type { SupervisorSessionDetection } from "../../../../../supervisor/session.js";

const APP_ID = "a0000107-0000-4000-8000-0000000000a1";
const TRANSCRIPT = "a0000107-0000-4000-8000-0000000000c1";
const OTHER_TRANSCRIPT = "a0000107-0000-4000-8000-0000000000c2";
const KEY = "acme-fix";
const NOW = "2026-12-04T09:05:00.000Z";
const APP_ENV = { [APP_SESSION_ID_ENV]: APP_ID };
const CLAUDE_ACTIVE: SupervisorSessionDetection = { kind: "active", session: { host: "claude-code", id: TRANSCRIPT } };

/** The app's answer vouching for the claimed session. */
const VOUCHED: Result<AppHarnessResponse, AppTransportFailure> = ok({
  kind: "session-origin",
  session: {
    directory: `/work/${KEY}`,
    handle: `app:${APP_ID}`,
    ledgerKey: KEY,
    openedAtIso: "2026-12-04T09:00:00.000Z",
    sessionId: APP_ID,
    state: "running",
    title: KEY,
    vendor: "claude",
  },
});

/** The seat's own `spawned` row. */
const SPAWNED: SessionEvent = {
  branch: KEY,
  cwd: `/work/${KEY}`,
  harness: "app",
  kind: "spawned",
  sessionId: APP_ID,
  sessionKey: KEY,
  slug: KEY,
  surfaceRef: `app:${APP_ID}`,
  tsIso: "2026-12-04T09:00:00.000Z",
  workspaceRef: `app:${APP_ID}`,
};

/** The binding line this seat writes. */
function bindingTo({ transcriptId }: { transcriptId: string }): SessionEvent {
  return {
    appTranscriptBinding: { sessionId: APP_ID, transcriptId, vendor: "claude" },
    kind: "noted",
    note: APP_TRANSCRIPT_BINDING_NOTE,
    sessionKey: KEY,
    tsIso: NOW,
  };
}

/** The ledger's text for these events. */
function ledgerOf({ events }: { events: readonly SessionEvent[] }): string {
  return events.map((event) => `${sessionEventLine({ event })}\n`).join("");
}

/** One run of the binding over fakes, and everything it asked, appended and printed. */
async function run({
  env = APP_ENV,
  detection = CLAUDE_ACTIVE,
  answer = VOUCHED,
  ledger = ok(ledgerOf({ events: [SPAWNED] })),
  appendThrows = false,
  appendThrown = new Error("disk full"),
  reportThrows = false,
}: {
  env?: Readonly<Record<string, string | undefined>>;
  detection?: SupervisorSessionDetection;
  answer?: Result<AppHarnessResponse, AppTransportFailure>;
  ledger?: Result<string>;
  appendThrows?: boolean;
  appendThrown?: unknown;
  reportThrows?: boolean;
}): Promise<{ asked: AppHarnessRequest[]; appended: SessionEvent[]; printed: string[]; ledgerReads: number }> {
  const asked: AppHarnessRequest[] = [];
  const appended: SessionEvent[] = [];
  const printed: string[] = [];
  let ledgerReads = 0;
  const deps: AppTranscriptBindingDeps = {
    append: ({ event }) => {
      if (appendThrows) {
        throw appendThrown;
      }
      appended.push(event);
    },
    detect: () => detection,
    nowIso: () => NOW,
    readLedger: () => {
      ledgerReads += 1;
      return ledger;
    },
    report: ({ line }) => {
      if (reportThrows) {
        throw new Error("stderr closed");
      }
      printed.push(line);
    },
    transport: async ({ request }) => {
      asked.push(request);
      return answer;
    },
  };
  await bindAppTranscriptOver({ deps, env });
  return { appended, asked, ledgerReads, printed };
}

describe("bindAppTranscriptOver", () => {
  it("does nothing at all for a seat with no app session id — no read, no request, no line", async () => {
    expect(await run({ env: {} })).toEqual({ appended: [], asked: [], ledgerReads: 0, printed: [] });
  });

  it("asks the app once with the seat's own vendor id, then appends exactly one binding line", async () => {
    const outcome = await run({});
    expect(outcome.asked).toEqual([
      { appSessionId: APP_ID, kind: "session.origin", vendor: "claude", vendorSessionId: TRANSCRIPT },
    ]);
    expect(outcome.appended).toEqual([bindingTo({ transcriptId: TRANSCRIPT })]);
    expect(outcome.printed).toEqual([]);
  });

  it("appends nothing and prints the app's refusal when the app will not vouch", async () => {
    const outcome = await run({
      answer: err({ code: "ORIGIN_REFUSED", kind: "refused", message: "the app holds another session there" }),
    });
    expect(outcome.appended).toEqual([]);
    expect(outcome.ledgerReads).toBe(0);
    expect(outcome.printed).toEqual([
      "handover start: app transcript binding not recorded: the app holds another session there",
    ]);
  });

  it("appends nothing and prints why when the app cannot be reached", async () => {
    const outcome = await run({
      answer: err({ causeCode: "ENOENT", kind: "unreachable", message: "the desktop app is not running" }),
    });
    expect(outcome.appended).toEqual([]);
    expect(outcome.printed).toEqual([
      "handover start: app transcript binding not recorded: the desktop app is not running",
    ]);
  });

  it("prints the claim's own error for an app id beside no vendor session, asking nothing", async () => {
    const outcome = await run({ detection: { kind: "missing" } });
    expect(outcome.asked).toEqual([]);
    expect(outcome.printed).toEqual([
      `handover start: app transcript binding not recorded: SLOPWEAVER_APP_SESSION_ID names app session ${APP_ID}, but no Claude Code or Codex session id is set to prove it by`,
    ]);
  });

  it("writes nothing for a seat already bound to this transcript, and says nothing", async () => {
    const outcome = await run({
      ledger: ok(ledgerOf({ events: [SPAWNED, bindingTo({ transcriptId: TRANSCRIPT })] })),
    });
    expect(outcome.appended).toEqual([]);
    expect(outcome.printed).toEqual([]);
  });

  it("keeps a first binding to another transcript and names both", async () => {
    const outcome = await run({
      ledger: ok(ledgerOf({ events: [SPAWNED, bindingTo({ transcriptId: OTHER_TRANSCRIPT })] })),
    });
    expect(outcome.appended).toEqual([]);
    expect(outcome.printed).toEqual([
      `handover start: app transcript binding not recorded: app session ${APP_ID} is already bound to claude transcript ${OTHER_TRANSCRIPT}, not ${TRANSCRIPT}; the first binding stands`,
    ]);
  });

  it("says so when the ledger holds no open app row for the seat", async () => {
    const outcome = await run({ ledger: ok("") });
    expect(outcome.appended).toEqual([]);
    expect(outcome.printed).toEqual([
      `handover start: app transcript binding not recorded: the session ledger holds no open app row for app:${APP_ID}`,
    ]);
  });

  it("refuses on an unreadable line naming this app session, but not on one naming another", async () => {
    const ours = await run({ ledger: ok(`${ledgerOf({ events: [SPAWNED] })}{"kind":"future","id":"${APP_ID}"}\n`) });
    expect(ours.appended).toEqual([]);
    expect(ours.printed).toEqual([
      `handover start: app transcript binding not recorded: session ledger line 2 will not read and names app session ${APP_ID}, so whether this seat is already bound is unknown`,
    ]);
    const theirs = await run({
      ledger: ok(`{"kind":"future","id":"someone-else"}\n${ledgerOf({ events: [SPAWNED] })}`),
    });
    expect(theirs.appended).toEqual([bindingTo({ transcriptId: TRANSCRIPT })]);
  });

  it("prints a ledger that did not read, and an append that threw, and resolves either way", async () => {
    const unread = await run({ ledger: err(["the session ledger did not read (EACCES)"]) });
    expect(unread.printed).toEqual([
      "handover start: app transcript binding not recorded: the session ledger did not read (EACCES)",
    ]);
    const thrown = await run({ appendThrows: true });
    expect(thrown.printed).toEqual(["handover start: app transcript binding not recorded: disk full"]);
  });

  it("resolves when the thrown value will not print, and when the printer itself throws", async () => {
    const unprintable = {
      toString: (): string => {
        throw new Error("conversion failed");
      },
    };
    const odd = await run({ appendThrown: unprintable, appendThrows: true });
    expect(odd.printed).toEqual([
      "handover start: app transcript binding not recorded: a value that will not print was thrown",
    ]);
    const silenced = await run({ appendThrows: true, reportThrows: true });
    expect([silenced.appended, silenced.printed]).toEqual([[], []]);
  });
});
