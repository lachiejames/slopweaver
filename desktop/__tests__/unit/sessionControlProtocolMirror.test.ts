/*
 * The app session harness's wire is written once and copied: the desktop's canonical
 * `desktop/src/sessionControlProtocol.ts` and the CLI's `src/sessionHarness/appProtocol.ts` must stay byte for byte
 * the same file, because neither tree can import the other — and so must its six siblings, `wireBasics.ts`,
 * `usageWire.ts`, `pictureWire.ts`, `credentialRouteWire.ts`, `launchSpecWire.ts` and `conversationWire.ts`, which
 * share one name in both trees so the specifier
 * importing them is the same bytes. This lane reaches both roots, so it holds every pair to one.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  boundedConversationNote,
  CONVERSATION_CLIENT_TURN_ID_MAX_CHARS,
  CONVERSATION_DELTA_MAX_CHARS,
  CONVERSATION_NOTE_MAX_CHARS,
  CONVERSATION_TEXT_MAX_CHARS,
  CONVERSATION_WAIT_MAX_MS,
} from "../../src/conversationWire";
import {
  APP_HARNESS_PROTOCOL_VERSION,
  APP_SESSION_ID_ENV,
  appHarnessSocketPath,
  isAppHarnessRequestEnvelope,
  isAppHarnessResponseEnvelope,
} from "../../src/sessionControlProtocol";

const REPO = join(__dirname, "..", "..", "..");

const SNAPSHOT = {
  directory: "/work/acme",
  handle: "app:0b5e",
  ledgerKey: "abc-1",
  openedAtIso: "2026-11-09T01:00:00.000Z",
  sessionId: "0b5e",
  state: "idle",
  title: "abc-1",
  vendor: "claude",
};

/** Each mirrored file: the desktop's canonical copy, then the CLI's. */
const MIRRORED: readonly { readonly canonical: string; readonly mirror: string }[] = [
  { canonical: "sessionControlProtocol.ts", mirror: "appProtocol.ts" },
  { canonical: "wireBasics.ts", mirror: "wireBasics.ts" },
  { canonical: "usageWire.ts", mirror: "usageWire.ts" },
  { canonical: "pictureWire.ts", mirror: "pictureWire.ts" },
  { canonical: "credentialRouteWire.ts", mirror: "credentialRouteWire.ts" },
  { canonical: "launchSpecWire.ts", mirror: "launchSpecWire.ts" },
  { canonical: "conversationWire.ts", mirror: "conversationWire.ts" },
];

describe("the app harness protocol", () => {
  it("names every mirrored file, so the byte-for-byte check below is not vacuous", () => {
    expect(MIRRORED.length).toBeGreaterThan(0);
    expect(MIRRORED.map((pair) => pair.canonical)).toEqual([
      "sessionControlProtocol.ts",
      "wireBasics.ts",
      "usageWire.ts",
      "pictureWire.ts",
      "credentialRouteWire.ts",
      "launchSpecWire.ts",
      "conversationWire.ts",
    ]);
  });

  it.each(MIRRORED)("is one file, byte for byte, in the desktop ($canonical) and in the CLI ($mirror)", (pair) => {
    const canonical = readFileSync(join(REPO, "desktop", "src", pair.canonical), "utf8");
    const mirror = readFileSync(join(REPO, "src", "sessionHarness", pair.mirror), "utf8");
    expect(canonical.length).toBeGreaterThan(0);
    expect(mirror).toBe(canonical);
  });

  it("accepts a message request with a known delivery and refuses an unknown one", () => {
    const envelope = {
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      request: { delivery: "now", kind: "message", sessionId: "0b5e", text: "hello" },
      requestId: "r1",
    };
    expect(isAppHarnessRequestEnvelope(envelope)).toBe(true);
    expect(isAppHarnessRequestEnvelope({ ...envelope, request: { ...envelope.request, delivery: "soon" } })).toBe(
      false,
    );
  });

  it("refuses a request at another protocol version or with no id", () => {
    const envelope = { protocolVersion: APP_HARNESS_PROTOCOL_VERSION, request: { kind: "list" }, requestId: "r1" };
    expect(isAppHarnessRequestEnvelope(envelope)).toBe(true);
    expect(isAppHarnessRequestEnvelope({ ...envelope, protocolVersion: 1 })).toBe(false);
    expect(isAppHarnessRequestEnvelope({ ...envelope, requestId: "" })).toBe(false);
  });

  it("accepts a launch request only for a Codex spec carrying a Codex home and the app its door was judged against", () => {
    const spec = {
      codexHome: "/h/codex-one",
      judgedInstanceId: "instance-a",
      directory: "/work/acme",
      ledgerKey: "abc-1",
      title: "abc-1",
      vendor: "codex",
    };
    const envelope = {
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      request: { kind: "launch.prepare", spec },
      requestId: "r2",
    };
    expect(isAppHarnessRequestEnvelope(envelope)).toBe(true);
    const { codexHome: _dropped, ...homeless } = spec;
    expect(isAppHarnessRequestEnvelope({ ...envelope, request: { kind: "launch.prepare", spec: homeless } })).toBe(
      false,
    );
    const { judgedInstanceId: _unjudged, ...unjudged } = spec;
    expect(isAppHarnessRequestEnvelope({ ...envelope, request: { kind: "launch.prepare", spec: unjudged } })).toBe(
      false,
    );
    expect(
      isAppHarnessRequestEnvelope({ ...envelope, request: { kind: "launch.prepare", spec: { ...spec, vendor: "x" } } }),
    ).toBe(false);
  });

  it("accepts a Claude launch request only with a credential store the plan routed, never a Codex field", () => {
    const spec = {
      claudeMdExcludes: ["/work/acme/AGENTS.md"],
      credential: { kind: "store", secureStorageDir: "/h/claude-two" },
      directory: "/work/acme",
      ledgerKey: "abc-1",
      title: "abc-1",
      vendor: "claude",
    };
    const prepare = (over: Record<string, unknown>) => ({
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      request: { kind: "launch.prepare", spec: { ...spec, ...over } },
      requestId: "r2",
    });
    expect(isAppHarnessRequestEnvelope(prepare({}))).toBe(true);
    expect(isAppHarnessRequestEnvelope(prepare({ credential: { kind: "store" } }))).toBe(false);
    expect(isAppHarnessRequestEnvelope(prepare({ codexHome: "/h/codex-one" }))).toBe(false);
    expect(
      [{ purpose: "messenger" }, { purpose: "chair" }].map((over) => isAppHarnessRequestEnvelope(prepare(over))),
    ).toEqual([true, false]);
  });

  it("accepts a conversation turn with a caller key and text inside their bounds, and refuses one past either", () => {
    const turn = { clientTurnId: "turn-1", kind: "conversation.turn.start", sessionId: "0b5e", text: "hello" };
    const envelope = (request: Record<string, unknown>) => ({
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      request,
      requestId: "r7",
    });
    expect(
      [
        turn,
        { ...turn, text: "x".repeat(CONVERSATION_TEXT_MAX_CHARS) },
        { ...turn, text: "x".repeat(CONVERSATION_TEXT_MAX_CHARS + 1) },
        { ...turn, text: "   " },
        { ...turn, clientTurnId: "" },
        { ...turn, clientTurnId: "k".repeat(CONVERSATION_CLIENT_TURN_ID_MAX_CHARS + 1) },
      ].map((request) => isAppHarnessRequestEnvelope(envelope(request))),
    ).toEqual([true, true, false, false, false, false]);
  });

  it("accepts an events read waiting up to the ceiling from a whole cursor, and refuses a longer wait or a cursor below 0", () => {
    const read = { after: 0, kind: "conversation.events.read", sessionId: "0b5e", waitMs: 0 };
    const envelope = (request: Record<string, unknown>) => ({
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      request,
      requestId: "r8",
    });
    expect(
      [
        read,
        { ...read, after: 12, waitMs: CONVERSATION_WAIT_MAX_MS },
        { ...read, waitMs: CONVERSATION_WAIT_MAX_MS + 1 },
        { ...read, after: -1 },
        { ...read, after: 1.5 },
        { kind: "conversation.history.read", sessionId: "0b5e" },
        { kind: "conversation.turn.stop", sessionId: "0b5e", turnId: "t-1" },
        { kind: "conversation.turn.stop", sessionId: "0b5e", turnId: "" },
      ].map((request) => isAppHarnessRequestEnvelope(envelope(request))),
    ).toEqual([true, true, false, false, false, true, true, false]);
  });

  it("accepts a read whose events rise to its cursor, and refuses one out of order, past its cursor or malformed", () => {
    const started = {
      atIso: "2026-12-02T01:00:00.000Z",
      clientTurnId: "turn-1",
      kind: "turn-started",
      seq: 4,
      text: "hello",
      turnId: "t-1",
    };
    const delta = { atIso: "2026-12-02T01:00:01.000Z", kind: "agent-text-delta", seq: 5, text: "hi", turnId: "t-1" };
    const answered = (response: Record<string, unknown>) => ({
      outcome: "answered",
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      requestId: "r9",
      response: { kind: "conversation.events", ...response },
    });
    expect(
      [
        { cut: null, events: [started, delta], nextAfter: 5 },
        { cut: { beforeSeq: 4, droppedEvents: 3 }, events: [started], nextAfter: 4 },
        { cut: null, events: [], nextAfter: 0 },
        { cut: null, events: [delta, started], nextAfter: 5 },
        { cut: null, events: [started, delta], nextAfter: 4 },
        { cut: null, events: [{ ...delta, text: "x".repeat(CONVERSATION_DELTA_MAX_CHARS + 1) }], nextAfter: 5 },
        { cut: { beforeSeq: 4, droppedEvents: 0 }, events: [started], nextAfter: 4 },
        { cut: null, events: [{ ...delta, kind: "tool-activity" }], nextAfter: 5 },
      ].map((response) => isAppHarnessResponseEnvelope(answered(response))),
    ).toEqual([true, true, true, false, false, false, false, false]);
  });

  it("accepts a turn accepted or stopped with a known disposition and the new refusal codes", () => {
    const answered = (response: Record<string, unknown>) => ({
      outcome: "answered",
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      requestId: "r10",
      response,
    });
    expect(
      [
        { clientTurnId: "turn-1", disposition: "queued", kind: "conversation.turn-accepted", turnId: "t-1" },
        { clientTurnId: "turn-1", disposition: "later", kind: "conversation.turn-accepted", turnId: "t-1" },
        { disposition: "already-ended", kind: "conversation.turn-stopped", turnId: "t-1" },
        { disposition: "queued", kind: "conversation.turn-stopped", turnId: "t-1" },
      ].map((response) => isAppHarnessResponseEnvelope(answered(response))),
    ).toEqual([true, false, true, false]);
    expect(
      ["CONVERSATION_UNSUPPORTED", "CLIENT_TURN_CONFLICT", "TURN_NOT_CURRENT", "CONVERSATION_FULL"].map((code) =>
        isAppHarnessResponseEnvelope({
          code,
          message: "refused",
          outcome: "refused",
          protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
          requestId: "r10",
        }),
      ),
    ).toEqual([true, true, true, true]);
  });

  it("cuts a long note to the bound ending in an ellipsis, never splitting a surrogate pair", () => {
    expect(boundedConversationNote({ text: "short" })).toBe("short");
    const cut = boundedConversationNote({ text: "a".repeat(CONVERSATION_NOTE_MAX_CHARS + 5) });
    expect(cut.length).toBe(CONVERSATION_NOTE_MAX_CHARS);
    expect(cut.endsWith("…")).toBe(true);
    const pair = boundedConversationNote({ text: `${"a".repeat(CONVERSATION_NOTE_MAX_CHARS - 2)}😀😀` });
    expect(pair).toBe(`${"a".repeat(CONVERSATION_NOTE_MAX_CHARS - 2)}…`);
  });

  it("accepts an answered close and a refusal with a known code, and refuses an unknown code", () => {
    const closed = {
      outcome: "answered",
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      requestId: "r3",
      response: { forced: true, kind: "closed", session: { ...SNAPSHOT, state: "closed" } },
    };
    expect(isAppHarnessResponseEnvelope(closed)).toBe(true);
    const refused = {
      code: "SESSION_NOT_FOUND",
      message: "no session app:0b5e",
      outcome: "refused",
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      requestId: "r3",
    };
    expect(isAppHarnessResponseEnvelope(refused)).toBe(true);
    expect(isAppHarnessResponseEnvelope({ ...refused, code: "TEAPOT" })).toBe(false);
  });

  it("refuses a session list holding one malformed snapshot", () => {
    const listed = {
      outcome: "answered",
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      requestId: "r4",
      response: { kind: "sessions", sessions: [SNAPSHOT, { ...SNAPSHOT, state: "asleep" }] },
    };
    expect(isAppHarnessResponseEnvelope(listed)).toBe(false);
    expect(isAppHarnessResponseEnvelope({ ...listed, response: { kind: "sessions", sessions: [SNAPSHOT] } })).toBe(
      true,
    );
  });

  it("puts the version-3 socket in one owner directory per user, under the root it is given", () => {
    expect(APP_HARNESS_PROTOCOL_VERSION).toBe(3);
    expect(appHarnessSocketPath({ root: "/tmp", uid: 501 })).toEqual({
      directory: "/tmp/slopweaver-501",
      socket: "/tmp/slopweaver-501/session-harness-v3.sock",
    });
  });

  it("names the app session's environment variable once, in the file both trees hold", () => {
    expect(APP_SESSION_ID_ENV).toBe("SLOPWEAVER_APP_SESSION_ID");
  });

  it("accepts an origin claim naming an app session, a vendor and a vendor session, and refuses one short of any", () => {
    const claim = { appSessionId: "0b5e", kind: "session.origin", vendor: "codex", vendorSessionId: "thread-1" };
    const envelope = (request: Record<string, unknown>) => ({
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      request,
      requestId: "r5",
    });
    const { vendorSessionId: _unclaimed, ...unclaimed } = claim;
    expect(
      [
        claim,
        { ...claim, vendor: "claude" },
        { ...claim, vendor: "gemini" },
        { ...claim, appSessionId: "" },
        { ...claim, vendorSessionId: "" },
        unclaimed,
      ].map((request) => isAppHarnessRequestEnvelope(envelope(request))),
    ).toEqual([true, true, false, false, false, false]);
  });

  it("accepts an origin answer carrying a snapshot and an origin refusal, and refuses an answer with no session", () => {
    const answered = {
      outcome: "answered",
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      requestId: "r6",
      response: { kind: "session-origin", session: SNAPSHOT },
    };
    expect(isAppHarnessResponseEnvelope(answered)).toBe(true);
    expect(isAppHarnessResponseEnvelope({ ...answered, response: { kind: "session-origin" } })).toBe(false);
    const refused = {
      code: "ORIGIN_REFUSED",
      message: "app session 0b5e does not run the vendor session this caller is in",
      outcome: "refused",
      protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
      requestId: "r6",
    };
    expect(isAppHarnessResponseEnvelope(refused)).toBe(true);
  });
});
