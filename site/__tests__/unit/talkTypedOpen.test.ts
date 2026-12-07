/*
 * Which verb a typed open asks and what its answer means: the owner's page asks `talk messenger`, the desktop test
 * instance's never does; the ChatGPT arm reads its offer exactly as `talk offer --typed` prints it; the Claude arm
 * carries its card and history; and every refusal reaches the page in words.
 */
import { describe, expect, it } from "vitest";

import { typedOpenOf } from "../../components/voice/typedTalkClient";
import type { SpawnOutcome } from "../../lib/spawnVerb";
import { typedArmOf, typedOpenAskOf } from "../../lib/talkTypedOpen";

/** A clean exit printing `out`. */
const clean = ({ out }: { out: string }): SpawnOutcome => ({ err: "", ok: true, out, tookMs: 1 });

/** An exit 1 printing `out`. */
const failed = ({ out }: { out: string }): SpawnOutcome => ({
  err: "",
  exitCode: 1,
  notMeasured: "slopweaver talk messenger --json exited 1",
  ok: false,
  out,
  tookMs: 1,
});

/** A typed offer shaped as `talk offer --typed --json` prints one. */
const OFFER = {
  appServer: {
    argv: ["app-server", "--strict-config"],
    codexHome: "/stores/codex-one",
    executable: "/vendored/codex",
    planAlias: "codex-one",
    unsetEnv: ["OPENAI_API_KEY"],
  },
  backendModel: "gpt-6-astra",
  continuity: { opener: "x" },
  model: "realtime-v3",
  pack: { leftOut: [] },
  realtime: { version: "v3", voice: "sol" },
  thread: { ephemeral: true },
  tools: ["read_page"],
  voice: "sol",
  writers: [],
};

const CLAUDE = {
  arm: "claude",
  history: { cut: null, events: [], nextAfter: 3 },
  ok: true,
  selectedBecause: { code: "SEAT_REFUSED", message: "the plan is paused" },
  session: { handle: "app:abc", reused: false, sessionId: "abc" },
};

describe("typedOpenAskOf", () => {
  it("asks talk messenger for the owner's page and talk offer for the test instance's, never the reverse", () => {
    expect([
      typedOpenAskOf({ instance: "owner", planHome: undefined }),
      typedOpenAskOf({ instance: "e2e", planHome: undefined }),
    ]).toEqual([
      { argv: ["talk", "messenger", "--json"], via: "messenger" },
      { argv: ["talk", "offer", "--typed", "--json", "--test-instance", "e2e"], via: "offer" },
    ]);
  });

  it("carries a proof console's plan home on the test instance's open, and never on the owner's Messenger", () => {
    expect([
      typedOpenAskOf({ instance: "owner", planHome: "/live" }),
      typedOpenAskOf({ instance: "e2e", planHome: "/live" }),
    ]).toEqual([
      { argv: ["talk", "messenger", "--json"], via: "messenger" },
      { argv: ["talk", "offer", "--typed", "--json", "--test-instance", "e2e", "--plan-home", "/live"], via: "offer" },
    ]);
  });
});

describe("typedArmOf", () => {
  it("opens the Claude arm on its card and history", () => {
    expect(typedArmOf({ ran: clean({ out: JSON.stringify(CLAUDE) }), via: "messenger" })).toEqual({
      claude: {
        arm: "claude",
        history: { cut: null, events: [], nextAfter: 3 },
        selectedBecause: { code: "SEAT_REFUSED", message: "the plan is paused" },
        session: { handle: "app:abc", reused: false, sessionId: "abc" },
      },
      kind: "claude",
    });
  });

  it("reads the ChatGPT arm's offer and a bare talk offer report the same way", () => {
    const viaMessenger = typedArmOf({
      ran: clean({ out: JSON.stringify({ arm: "chatgpt", offer: OFFER, ok: true }) }),
      via: "messenger",
    });
    const viaOffer = typedArmOf({ ran: clean({ out: JSON.stringify(OFFER) }), via: "offer" });
    expect([viaMessenger.kind, viaMessenger]).toEqual(["chatgpt", viaOffer]);
  });

  it("passes the verb's own refusal on, read off stdout though it exited 1", () => {
    const out = JSON.stringify({
      error: { code: "REGISTER_UNREADABLE", message: "the register is unreadable" },
      ok: false,
    });
    expect(typedArmOf({ ran: failed({ out }), via: "messenger" })).toEqual({
      kind: "refused",
      reason: "the Messenger was never opened: the register is unreadable",
    });
  });

  it("refuses an arm printed by a run that did not exit cleanly, and a run that printed nothing readable", () => {
    expect([
      typedArmOf({ ran: failed({ out: JSON.stringify(CLAUDE) }), via: "messenger" }),
      typedArmOf({ ran: failed({ out: "" }), via: "messenger" }),
      typedArmOf({ ran: clean({ out: '{"arm":"gemini","ok":true}' }), via: "messenger" }),
    ]).toEqual([
      { kind: "refused", reason: "the Messenger was never opened: slopweaver talk messenger --json exited 1" },
      { kind: "refused", reason: "the Messenger was never opened: slopweaver talk messenger --json exited 1" },
      { kind: "refused", reason: "the Messenger was never opened: talk messenger printed JSON that carries no arm" },
    ]);
  });

  it("keeps the test instance's refusals in the ChatGPT plan's words", () => {
    expect(typedArmOf({ ran: failed({ out: "" }), via: "offer" })).toEqual({
      kind: "refused",
      reason: "the conversation was never put to the ChatGPT plan: slopweaver talk messenger --json exited 1",
    });
  });
});

describe("typedOpenOf", () => {
  const open = {
    backendModel: "Claude card",
    callId: "c-1",
    modelHost: "claude",
    ok: true,
    packed: false,
    threadId: "abc",
    tools: [],
    writers: [],
  };

  it("reads a Claude open with no page tools", () => {
    expect(typedOpenOf({ body: open, status: 200 })).toEqual(open);
  });

  it("reads a ChatGPT open, its pack unsure read as carried", () => {
    expect(
      typedOpenOf({
        body: { ...open, backendModel: "gpt-test", modelHost: "chatgpt", packed: "?", tools: ["corpus_search", 3] },
        status: 200,
      }),
    ).toEqual({ ...open, backendModel: "gpt-test", modelHost: "chatgpt", packed: true, tools: ["corpus_search"] });
  });

  it("reads an open naming no model host as unread, and a refusal in the route's words", () => {
    expect([
      typedOpenOf({ body: { ...open, modelHost: undefined }, status: 200 }),
      typedOpenOf({ body: { notOpened: "the plan is paused", ok: false }, status: 200 }),
      typedOpenOf({ body: undefined, status: 502 }),
    ]).toEqual([
      { notOpened: "the typed route answered HTTP 200 with no reading", ok: false },
      { notOpened: "the plan is paused", ok: false },
      { notOpened: "the typed route answered HTTP 502 with no reading", ok: false },
    ]);
  });
});
