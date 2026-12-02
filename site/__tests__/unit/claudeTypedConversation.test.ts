/*
 * The Claude arm's typed conversation over a plain fake port and clock: a send is idempotent by the page's id and
 * tells refused from ambiguous; the card's answer streams onto the page; the page's Stop stops the running turn and
 * lets go without closing the card; the card closing ends it once; and the verbs' endings read as they should.
 */
import { err, ok, type Result } from "neverthrow";
import { describe, expect, it } from "vitest";

import {
  type ClaudeConversationPort,
  type ClaudeSendOutcome,
  type ClaudeStopOutcome,
  sendArgvOf,
  sendOutcomeOf,
  stopArgvOf,
  stopOutcomeOf,
} from "../../lib/claudeConversationPort";
import type { ClaudeConversationRead } from "../../lib/claudeConversationWire";
import { ClaudeTypedConversation } from "../../lib/claudeTypedConversation";
import { PLAN_CALL_LIMITS, type SequencedEvent } from "../../lib/planCallContract";
import { type FollowError, FollowErrors } from "../../lib/spawnFollowVerb";
import { STILL_REPLYING } from "../../lib/talkTypedSession";

const OPEN_MS = Date.parse("2026-12-03T10:00:00.000Z");
const LIVE = "2026-12-03T10:00:01.000Z";
const EMPTY: ClaudeConversationRead = { cut: null, events: [], nextAfter: 0 };

/** A clock the test moves, whose timers the test fires. */
function fakeClock(): {
  readonly clock: { nowMs: () => number; after: (input: { ms: number; run: () => void }) => () => void };
  readonly advance: (input: { ms: number }) => void;
} {
  let now = OPEN_MS;
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  return {
    advance: ({ ms }) => {
      now += ms;
      for (const timer of timers) {
        if (timer.live && timer.at <= now) {
          timer.live = false;
          timer.run();
        }
      }
    },
    clock: {
      after: ({ ms, run }) => {
        const timer = { at: now + ms, live: true, run };
        timers.push(timer);
        return () => {
          timer.live = false;
        };
      },
      nowMs: () => now,
    },
  };
}

/** A port whose sends and stops answer what the test queues, recording every call. */
function fakePort({ sends = [], stops = [] }: { sends?: ClaudeSendOutcome[]; stops?: ClaudeStopOutcome[] }): {
  readonly port: ClaudeConversationPort;
  readonly sent: { handle: string; messageId: string; text: string }[];
  readonly stopped: { handle: string; turnId: string }[];
  readonly followed: { after: number; handle: string }[];
  readonly line: (input: { line: string }) => void;
  readonly end: (input: { outcome: Result<void, FollowError> }) => void;
  readonly kills: () => number;
} {
  const sent: { handle: string; messageId: string; text: string }[] = [];
  const stopped: { handle: string; turnId: string }[] = [];
  const followed: { after: number; handle: string }[] = [];
  let onLine: (line: string) => void = () => undefined;
  let onEnd: (outcome: Result<void, FollowError>) => void = () => undefined;
  let kills = 0;
  return {
    end: ({ outcome }) => {
      onEnd(outcome);
    },
    followed,
    kills: () => kills,
    line: ({ line }) => {
      onLine(line);
    },
    port: {
      follow: (input) => {
        followed.push({ after: input.after, handle: input.handle });
        onLine = input.onLine;
        onEnd = input.onEnd;
        return {
          kill: () => {
            kills += 1;
          },
        };
      },
      send: async (input) => {
        sent.push(input);
        return sends.shift()!;
      },
      stopTurn: async (input) => {
        stopped.push(input);
        return stops.shift()!;
      },
    },
    sent,
    stopped,
  };
}

/** Make a conversation over the fakes, collecting what the page is sent. */
function opened({
  history = EMPTY,
  sends,
  stops,
}: {
  history?: ClaudeConversationRead;
  sends?: ClaudeSendOutcome[];
  stops?: ClaudeStopOutcome[];
}): ReturnType<typeof fakePort> &
  ReturnType<typeof fakeClock> & {
    readonly conversation: ClaudeTypedConversation;
    readonly page: SequencedEvent[];
    readonly forgotten: string[];
    readonly unsubscribe: () => void;
  } {
  const time = fakeClock();
  const fake = fakePort({ sends, stops });
  const forgotten: string[] = [];
  const conversation = new ClaudeTypedConversation({
    clock: time.clock,
    handle: "app:abc",
    history,
    id: "c-1",
    onEnded: ({ id }) => {
      forgotten.push(id);
    },
    port: fake.port,
  });
  const page: SequencedEvent[] = [];
  const listening = conversation.subscribe({
    after: 0,
    listener: (event) => {
      page.push(event);
    },
  });
  return { ...time, ...fake, conversation, forgotten, page, unsubscribe: listening.unsubscribe };
}

const accepted = ({ turnId }: { turnId: string }): ClaudeSendOutcome => ({
  accepted: { clientTurnId: "m-1", disposition: "started", turnId },
  kind: "accepted",
});

const eventLine = ({ event }: { event: Record<string, unknown> }): string => JSON.stringify({ event, kind: "event" });

describe("ClaudeTypedConversation.say", () => {
  it("sends once per page id, and answers a retry with the first outcome", async () => {
    const run = opened({ sends: [accepted({ turnId: "t1" })] });
    const first = await run.conversation.say({ messageId: "m-1", text: "what changed?" });
    const again = await run.conversation.say({ messageId: "m-1", text: "what changed?" });
    expect([first, again, run.sent]).toEqual([
      { kind: "accepted", turnId: "t1" },
      { kind: "accepted", turnId: "t1" },
      [{ handle: "app:abc", messageId: "m-1", text: "what changed?" }],
    ]);
  });

  it("refuses a second message while the first's answer is still owed, and takes one after it ends", async () => {
    const run = opened({ sends: [accepted({ turnId: "t1" }), accepted({ turnId: "t2" })] });
    await run.conversation.say({ messageId: "m-1", text: "one" });
    const early = await run.conversation.say({ messageId: "m-2", text: "two" });
    run.line({
      line: eventLine({ event: { atIso: LIVE, kind: "turn-ended", seq: 1, stopReason: "end_turn", turnId: "t1" } }),
    });
    const later = await run.conversation.say({ messageId: "m-3", text: "three" });
    expect([early, later, run.sent.length]).toEqual([
      { kind: "refused", reason: STILL_REPLYING },
      { kind: "accepted", turnId: "t2" },
      2,
    ]);
  });

  it("passes a refusal on, and holds an ambiguous send's maybe-turn until the card starts one or the hold passes", async () => {
    const run = opened({
      sends: [
        { kind: "refused", reason: "the Claude card did not take the message: usage" },
        { kind: "ambiguous", reason: "the Claude card may have taken it: timed out" },
      ],
    });
    const refused = await run.conversation.say({ messageId: "m-1", text: "one" });
    const replyingAfterRefusal = run.conversation.replying;
    const ambiguous = await run.conversation.say({ messageId: "m-2", text: "two" });
    const replyingAfterAmbiguous = run.conversation.replying;
    run.line({
      line: eventLine({
        event: { atIso: LIVE, clientTurnId: "m-2", kind: "turn-started", seq: 1, text: "two", turnId: "t2" },
      }),
    });
    run.line({
      line: eventLine({ event: { atIso: LIVE, kind: "turn-ended", seq: 2, stopReason: "end_turn", turnId: "t2" } }),
    });
    expect([refused, replyingAfterRefusal, ambiguous, replyingAfterAmbiguous, run.conversation.replying]).toEqual([
      { kind: "refused", reason: "the Claude card did not take the message: usage" },
      false,
      { kind: "ambiguous", reason: "the Claude card may have taken it: timed out" },
      true,
      false,
    ]);
  });

  it("refuses a blank message without sending it", async () => {
    const run = opened({});
    expect([await run.conversation.say({ messageId: "m-1", text: "  " }), run.sent]).toEqual([
      { kind: "refused", reason: "there is nothing to send" },
      [],
    ]);
  });
});

describe("the card's answer", () => {
  it("streams onto the page, the partial on the telemetry ring, and follows from the history's cursor", () => {
    const run = opened({ history: { ...EMPTY, nextAfter: 41 } });
    run.line({
      line: eventLine({
        event: { atIso: LIVE, clientTurnId: "m-1", kind: "turn-started", seq: 42, text: "q", turnId: "t1" },
      }),
    });
    run.line({
      line: eventLine({ event: { atIso: LIVE, kind: "agent-text-delta", seq: 43, text: "Done.", turnId: "t1" } }),
    });
    run.line({
      line: eventLine({ event: { atIso: LIVE, kind: "turn-ended", seq: 44, stopReason: "end_turn", turnId: "t1" } }),
    });
    expect([run.followed, run.page.map((entry) => entry.event)]).toEqual([
      [{ after: 41, handle: "app:abc" }],
      [
        { kind: "codex-turn", phase: "started", turnId: "t1" },
        { final: false, itemId: "card:t1", kind: "written", text: "Done.", turnId: "t1" },
        { final: true, itemId: "card:t1", kind: "written", text: "Done.", turnId: "t1" },
        { failure: null, kind: "codex-turn", phase: "completed", status: "completed", turnId: "t1" },
      ],
    ]);
  });

  it("sends an unreadable line as an error and keeps reading", () => {
    const run = opened({});
    run.line({ line: "not json" });
    expect([run.page.map((entry) => entry.event), run.conversation.ended]).toEqual([
      [
        {
          kind: "error",
          message:
            "a line of the Claude card could not be read: cmux follow printed something that is not JSON, beginning `not json`",
        },
      ],
      false,
    ]);
  });

  it("ends once when the card closes, killing the follow and forgetting the conversation", () => {
    const run = opened({});
    run.line({ line: eventLine({ event: { atIso: LIVE, kind: "closed", reason: "the owner closed it", seq: 1 } }) });
    run.end({ outcome: ok(undefined) });
    expect([run.page.map((entry) => entry.event), run.kills(), run.forgotten]).toEqual([
      [{ kind: "closed", reason: "the Claude card closed: the owner closed it" }],
      1,
      ["c-1"],
    ]);
  });

  it("ends naming a follow that failed", () => {
    const run = opened({});
    run.end({ outcome: err(FollowErrors.lineTooLong()) });
    expect(run.page.map((entry) => entry.event)).toEqual([
      {
        kind: "closed",
        reason: `the Claude card could not be read any more: cmux follow printed a line past ${String(16_000 * 6 + 1024)} characters, so it was stopped`,
      },
    ]);
  });

  it("ends at once when the history already holds the card's close, and never follows it", () => {
    const history = {
      cut: null,
      events: [{ atIso: LIVE, kind: "closed" as const, reason: "gone", seq: 1 }],
      nextAfter: 1,
    };
    const run = opened({ history });
    expect([run.conversation.ended, run.followed, run.forgotten]).toEqual([true, [], ["c-1"]]);
  });
});

describe("ending it", () => {
  it("on the page's Stop, stops the running turn, then lets the card go without closing it", async () => {
    const run = opened({
      sends: [accepted({ turnId: "t1" })],
      stops: [{ kind: "stopped", stopped: { disposition: "requested", turnId: "t1" } }],
    });
    await run.conversation.say({ messageId: "m-1", text: "go" });
    await run.conversation.end({ reason: "stopped from the page" });
    await run.conversation.end({ reason: "again" });
    expect([run.stopped, run.kills(), run.page.map((entry) => entry.event), run.forgotten]).toEqual([
      [{ handle: "app:abc", turnId: "t1" }],
      1,
      [{ kind: "closed", reason: "stopped from the page" }],
      ["c-1"],
    ]);
  });

  it("says so when the turn's stop failed, and still lets go", async () => {
    const run = opened({
      sends: [accepted({ turnId: "t1" })],
      stops: [{ kind: "failed", reason: "no answer in 20s" }],
    });
    await run.conversation.say({ messageId: "m-1", text: "go" });
    await run.conversation.end({ reason: "stopped from the page" });
    expect(run.page.map((entry) => entry.event)).toEqual([
      { kind: "error", message: "the Claude card's answer was not stopped: no answer in 20s" },
      { kind: "closed", reason: "stopped from the page" },
    ]);
  });

  it("stops no turn when none runs", async () => {
    const run = opened({});
    await run.conversation.end({ reason: "stopped from the page" });
    expect([run.stopped, run.conversation.ended]).toEqual([[], true]);
  });

  it("lets go when the page's stream is gone past the grace, and at the ceiling", () => {
    const absent = opened({});
    absent.unsubscribe();
    absent.advance({ ms: PLAN_CALL_LIMITS.streamAbsentMs - 1 });
    const beforeGrace = absent.conversation.ended;
    absent.advance({ ms: 1 });
    const ceiling = opened({});
    ceiling.advance({ ms: PLAN_CALL_LIMITS.lifetimeMs });
    expect([beforeGrace, absent.conversation.ended, absent.kills(), ceiling.page.at(-1)!.event]).toEqual([
      false,
      true,
      1,
      { kind: "closed", reason: "the typed conversation reached its 90-minute ceiling" },
    ]);
  });
});

describe("the verbs' endings", () => {
  const failed = ({ exitCode }: { exitCode: number | undefined }) =>
    ({ err: "", exitCode, notMeasured: "why", ok: false, out: "", tookMs: 1 }) as const;

  it("reads a send: usage refused, any other failure or unreadable answer ambiguous", () => {
    expect([
      sendOutcomeOf({ ran: failed({ exitCode: 2 }) }),
      sendOutcomeOf({ ran: failed({ exitCode: 1 }) }),
      sendOutcomeOf({ ran: failed({ exitCode: undefined }) }),
      sendOutcomeOf({ ran: { err: "", ok: true, out: "{}", tookMs: 1 } }).kind,
      sendOutcomeOf({
        ran: {
          err: "",
          ok: true,
          out: '{"clientTurnId":"m-1","turnId":"t1","disposition":"already-accepted"}',
          tookMs: 1,
        },
      }),
    ]).toEqual([
      { kind: "refused", reason: "the Claude card did not take the message: why" },
      { kind: "ambiguous", reason: "the Claude card may have taken it: why" },
      { kind: "ambiguous", reason: "the Claude card may have taken it: why" },
      "ambiguous",
      { accepted: { clientTurnId: "m-1", disposition: "already-accepted", turnId: "t1" }, kind: "accepted" },
    ]);
  });

  it("reads a stop", () => {
    expect([
      stopOutcomeOf({ ran: failed({ exitCode: 1 }) }),
      stopOutcomeOf({ ran: { err: "", ok: true, out: '{"disposition":"requested","turnId":"t1"}', tookMs: 1 } }),
    ]).toEqual([
      { kind: "failed", reason: "why" },
      { kind: "stopped", stopped: { disposition: "requested", turnId: "t1" } },
    ]);
  });

  it("puts the owner's text last, after a double dash, so a leading dash is never read as a flag", () => {
    expect([
      sendArgvOf({ handle: "app:abc", messageId: "m-1", text: "- a list item" }),
      stopArgvOf({ handle: "app:abc", turnId: "t1" }),
    ]).toEqual([
      ["cmux", "send", "--workspace", "app:abc", "--harness", "app", "--message-id", "m-1", "--", "- a list item"],
      ["cmux", "stop", "app:abc", "--harness", "app", "--turn-id", "t1"],
    ]);
  });
});
