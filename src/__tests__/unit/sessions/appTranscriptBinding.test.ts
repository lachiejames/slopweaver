/*
 * An app seat's transcript binding in the session ledger: the `noted` line that carries it, decoded strictly and read
 * by an older checkout as a plain note; the fold that sets it on one open app row, first binding wins, kept through a
 * resume, an app quit and a close; and the pure plan `handover start` writes from.
 */
import { describe, expect, it } from "vitest";

import { APP_TRANSCRIPT_BINDING_NOTE, appTranscriptBindingPlan } from "../../../sessions/appTranscriptBinding.js";
import { foldSessions, parseSessionLog, type SessionEvent, sessionEventLine } from "../../../sessions/session.js";

const APP_ID = "0b7f3a52-8d1e-4c2a-9f6b-3e5d7c9a1b24";
const OTHER_APP_ID = "5c2e9d18-4b7a-4f3e-8a1c-6d9b2e4f7a30";
const TRANSCRIPT = "a0000107-0000-4000-8000-0000000000c1";
const OTHER_TRANSCRIPT = "a0000107-0000-4000-8000-0000000000c2";
const KEY = "acme-fix";

/** The `spawned` line the app harness's recorder writes for one seat. */
function spawned({
  sessionId,
  harness = "app",
  tsIso = "2026-12-04T09:00:00.000Z",
  sessionKey = KEY,
}: {
  sessionId: string;
  harness?: string;
  tsIso?: string;
  sessionKey?: string;
}): SessionEvent {
  return {
    branch: sessionKey,
    cwd: `/repo/.claude/worktrees.noindex/${sessionKey}`,
    harness,
    kind: "spawned",
    sessionId,
    sessionKey,
    slug: sessionKey,
    surfaceRef: `app:${sessionId}`,
    tsIso,
    workspaceRef: `app:${sessionId}`,
  };
}

/** The binding line a seat writes. */
function bound({
  sessionId = APP_ID,
  transcriptId = TRANSCRIPT,
  sessionKey = KEY,
}: {
  sessionId?: string;
  transcriptId?: string;
  sessionKey?: string;
}): SessionEvent {
  return {
    appTranscriptBinding: { sessionId, transcriptId, vendor: "claude" },
    kind: "noted",
    note: APP_TRANSCRIPT_BINDING_NOTE,
    sessionKey,
    tsIso: "2026-12-04T09:05:00.000Z",
  };
}

/** The ledger's text for these events, one line each, as the store writes it. */
function ledgerText({ events }: { events: readonly SessionEvent[] }): string {
  return events.map((event) => `${sessionEventLine({ event })}\n`).join("");
}

/** The fold over these events, read back through the ledger's own line encoding. */
function folded({ events }: { events: readonly SessionEvent[] }): ReturnType<typeof foldSessions> {
  const parsed = parseSessionLog({ text: ledgerText({ events }) });
  expect(parsed.unreadable).toEqual([]);
  return foldSessions({ events: parsed.events });
}

describe("the binding line", () => {
  it("round-trips through the ledger's own encoding", () => {
    const event = bound({});
    const parsed = parseSessionLog({ text: ledgerText({ events: [event] }) });
    expect(parsed.unreadable).toEqual([]);
    expect(parsed.events).toEqual([event]);
  });

  it("is a `noted` line with a string note, the two fields an older checkout's decoder requires", () => {
    const line: unknown = JSON.parse(sessionEventLine({ event: bound({}) }));
    expect(line).toMatchObject({ kind: "noted", note: APP_TRANSCRIPT_BINDING_NOTE, sessionKey: KEY });
  });

  it("refuses a binding that is malformed in any part, rather than reading half of it", () => {
    const base = JSON.parse(sessionEventLine({ event: bound({}) })) as Record<string, unknown>;
    const variants: readonly unknown[] = [
      { sessionId: APP_ID, transcriptId: TRANSCRIPT },
      { sessionId: APP_ID, transcriptId: TRANSCRIPT, vendor: "gemini" },
      { sessionId: "", transcriptId: TRANSCRIPT, vendor: "claude" },
      { sessionId: APP_ID, transcriptId: "  ", vendor: "claude" },
      { extra: 1, sessionId: APP_ID, transcriptId: TRANSCRIPT, vendor: "claude" },
      "not-an-object",
    ];
    const text = variants.map((appTranscriptBinding) => JSON.stringify({ ...base, appTranscriptBinding })).join("\n");
    expect(parseSessionLog({ text }).unreadable).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("leaves a plain note exactly as it always read", () => {
    const note: SessionEvent = { kind: "noted", note: "routed here for the fix", sessionKey: KEY, tsIso: "t" };
    expect(parseSessionLog({ text: ledgerText({ events: [note] }) }).events).toEqual([note]);
  });
});

describe("the fold", () => {
  it("sets the transcript on the open app row with that id, and moves neither its note nor its last event", () => {
    const note: SessionEvent = {
      kind: "noted",
      note: "human note",
      sessionKey: KEY,
      tsIso: "2026-12-04T09:01:00.000Z",
    };
    const [row] = folded({ events: [spawned({ sessionId: APP_ID }), note, bound({})] });
    expect(row!.transcriptId).toBe(TRANSCRIPT);
    expect(row!.transcriptVendor).toBe("claude");
    expect(row!.latestNote).toBe("human note");
    expect(row!.lastEventIso).toBe("2026-12-04T09:01:00.000Z");
  });

  it("keeps the first binding: a repeat or a different second binding changes nothing", () => {
    const [row] = folded({
      events: [spawned({ sessionId: APP_ID }), bound({}), bound({}), bound({ transcriptId: OTHER_TRANSCRIPT })],
    });
    expect(row!.transcriptId).toBe(TRANSCRIPT);
  });

  it("makes no row for a binding no open app row carries, and binds no cmux, other-id or closed row", () => {
    const closed: SessionEvent = {
      kind: "closed",
      sessionId: OTHER_APP_ID,
      sessionKey: KEY,
      tsIso: "2026-12-04T09:02:00.000Z",
    };
    expect(folded({ events: [bound({ sessionKey: "nobody" })] })).toEqual([]);
    const rows = folded({
      events: [
        spawned({ harness: "cmux", sessionId: APP_ID }),
        spawned({ sessionId: OTHER_APP_ID, tsIso: "2026-12-04T09:01:00.000Z" }),
        closed,
        bound({}),
        bound({ sessionId: OTHER_APP_ID }),
      ],
    });
    expect(rows.map((row) => row.transcriptId)).toEqual([undefined, undefined]);
  });

  it("binds the newest of two open rows under one id, never the older duplicate", () => {
    const rows = folded({
      events: [
        spawned({ sessionId: APP_ID }),
        spawned({ sessionId: APP_ID, tsIso: "2026-12-04T09:01:00.000Z" }),
        bound({}),
      ],
    });
    expect(rows.map((row) => row.transcriptId)).toEqual([TRANSCRIPT, undefined]);
  });

  it("binds the newest open row under ANY key, even when the line names an older row's key", () => {
    const rows = folded({
      events: [
        spawned({ sessionId: APP_ID, sessionKey: "acme-old" }),
        spawned({ sessionId: APP_ID, sessionKey: "acme-new", tsIso: "2026-12-04T09:01:00.000Z" }),
        bound({ sessionKey: "acme-old" }),
      ],
    });
    expect(rows.map((row) => [row.sessionKey, row.transcriptId])).toEqual([
      ["acme-new", TRANSCRIPT],
      ["acme-old", undefined],
    ]);
  });

  it("keeps the binding through an app quit, a resume and a close", () => {
    const quit: SessionEvent = {
      kind: "app-quit",
      reason: "quit",
      sessions: [{ sessionId: APP_ID, sessionKey: KEY }],
      tsIso: "2026-12-04T09:10:00.000Z",
    };
    const resumed: SessionEvent = {
      kind: "resumed",
      sessionId: APP_ID,
      sessionKey: KEY,
      tsIso: "2026-12-04T09:11:00.000Z",
    };
    const closed: SessionEvent = {
      kind: "closed",
      sessionId: APP_ID,
      sessionKey: KEY,
      tsIso: "2026-12-04T09:12:00.000Z",
    };
    const base = [spawned({ sessionId: APP_ID }), bound({})];
    expect(folded({ events: [...base, quit] })[0]!.transcriptId).toBe(TRANSCRIPT);
    expect(folded({ events: [...base, quit, resumed] })[0]!.transcriptId).toBe(TRANSCRIPT);
    const ended = folded({ events: [...base, quit, resumed, closed] })[0]!;
    expect(ended.status).toBe("closed");
    expect(ended.transcriptId).toBe(TRANSCRIPT);
  });
});

describe("appTranscriptBindingPlan", () => {
  const plan = ({ events, transcriptId = TRANSCRIPT }: { events: readonly SessionEvent[]; transcriptId?: string }) =>
    appTranscriptBindingPlan({
      appSessionId: APP_ID,
      items: folded({ events }),
      transcriptId,
      tsIso: "2026-12-04T09:05:00.000Z",
      vendor: "claude",
    });

  it("appends exactly the binding line, under the row's own key, for an unbound open app row", () => {
    expect(plan({ events: [spawned({ sessionId: APP_ID })] })).toEqual({ event: bound({}), kind: "append" });
  });

  it("writes nothing when the row already names this transcript", () => {
    expect(plan({ events: [spawned({ sessionId: APP_ID }), bound({})] })).toEqual({ kind: "already-bound" });
  });

  it("names the recorded transcript when the row is bound to another, and writes nothing", () => {
    expect(plan({ events: [spawned({ sessionId: APP_ID }), bound({})], transcriptId: OTHER_TRANSCRIPT })).toEqual({
      kind: "conflict",
      recordedTranscriptId: TRANSCRIPT,
      recordedVendor: "claude",
    });
  });

  it("finds no row for a closed, cmux or other-id row", () => {
    const closed: SessionEvent = {
      kind: "closed",
      sessionId: APP_ID,
      sessionKey: KEY,
      tsIso: "2026-12-04T09:02:00.000Z",
    };
    expect(plan({ events: [spawned({ sessionId: APP_ID }), closed] })).toEqual({ kind: "no-open-row" });
    expect(plan({ events: [spawned({ harness: "cmux", sessionId: APP_ID })] })).toEqual({ kind: "no-open-row" });
    expect(plan({ events: [spawned({ sessionId: OTHER_APP_ID })] })).toEqual({ kind: "no-open-row" });
  });
});
