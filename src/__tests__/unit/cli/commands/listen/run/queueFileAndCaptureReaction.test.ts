/**
 * The two capture-time wrappers: `withCaptureLedger` records the canonical mention JSON before the handler runs, and
 * `withCaptureReaction` reacts to the tag before the handler runs without ever stopping it.
 */
import { describe, expect, it } from "vitest";

import { withCaptureLedger } from "../../../../../../cli/commands/listen/capturingHandler.js";
import { emitOnly } from "../../../../../../cli/commands/listen/emit.js";
import { type CaptureReactionDeps, withCaptureReaction } from "../../../../../../cli/commands/listen/run.js";
import type { Mention, MentionHandler } from "../../../../../../live/listen/mention.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../../../ledgerFake.js";
import { memoryListenerPorts } from "../../../../../listenerPortsFixture.js";

describe("withCaptureLedger and withCaptureReaction", () => {
  const MENTION: Mention = {
    channel: "C_BOT",
    messageTs: "1785114398.557099",
    surface: "channel",
    text: "what are my open PRs?",
    threadTs: "1785114000.000100",
    userId: "U_ASKER",
  };

  const now = (): Date => new Date("2026-12-09T01:00:00.000Z");
  const noLog = (): void => undefined;

  /** The lines the capture ledger holds, as text. */
  const recorded = ({ stores }: { stores: ReturnType<typeof memoryListenerPorts> }): string[] =>
    stores.captures.store.lines.map((stored) => stored.line.toString("utf8"));

  it("records the canonical mention JSON in the capture ledger before calling the wrapped handler", async () => {
    const stores = memoryListenerPorts({ now });
    const handledOrder: string[] = [];
    const handler: MentionHandler = async (mention) => {
      handledOrder.push(`${mention.messageTs}@${String(recorded({ stores }).length)}`);
    };

    await withCaptureLedger({ captures: stores.ports.captures, handler, home: "/tmp/h", log: noLog })(MENTION);

    expect(recorded({ stores }).length).toBe(1);
    expect(JSON.parse(recorded({ stores })[0]!)).toEqual({
      channel: "C_BOT",
      messageTs: "1785114398.557099",
      replyTarget: { channel: "C_BOT", threadTs: "1785114000.000100" },
      surface: "channel",
      text: "what are my open PRs?",
      threadTs: "1785114000.000100",
      userId: "U_ASKER",
    });
    expect(handledOrder).toEqual(["1785114398.557099@1"]);
  });

  it("records the canonical JSON even when the wrapped handler is the READABLE-lines emitter", async () => {
    const stores = memoryListenerPorts({ now });
    const readableLines: string[] = [];
    const handler = emitOnly({ json: false, sink: ({ line }) => readableLines.push(line) });

    await withCaptureLedger({ captures: stores.ports.captures, handler, home: "/tmp/h", log: noLog })(MENTION);

    expect(readableLines).toEqual([
      "from: U_ASKER (channel)",
      "reply in: C_BOT thread 1785114000.000100",
      "asked: what are my open PRs?",
    ]);
    expect(JSON.parse(recorded({ stores })[0]!).userId).toBe("U_ASKER");
  });

  it("records before the wrapped handler, so the capture is durable even if the handler throws", async () => {
    const stores = memoryListenerPorts({ now });
    const handler: MentionHandler = async () => {
      throw new Error("handler blew up");
    };

    await expect(
      withCaptureLedger({ captures: stores.ports.captures, handler, home: "/tmp/h", log: noLog })(MENTION),
    ).rejects.toThrow("handler blew up");
    expect(recorded({ stores }).length).toBe(1);
  });

  it("narrates a store that will not take the line and still runs the wrapped handler", async () => {
    const stores = memoryListenerPorts({ now });
    stores.captures.failNext({ code: "storeUnavailable" });
    const narrated: string[] = [];
    const handled: string[] = [];
    const handler: MentionHandler = async (mention) => {
      handled.push(mention.messageTs);
    };

    await withCaptureLedger({
      captures: stores.ports.captures,
      handler,
      home: "/tmp/h",
      log: ({ line }) => {
        narrated.push(line);
      },
    })(MENTION);

    expect(handled).toEqual(["1785114398.557099"]);
    expect(narrated).toEqual([
      `could not record the captured tag — continuing: the listener's captured-tag ledger could not take the line: the store could not be opened: ${LEDGER_FAKE_OUTAGE_REASON}`,
    ]);
    expect(recorded({ stores })).toEqual([]);
  });

  /** A recording fixture: every call to `addReaction` and to the wrapped handler, in order. */
  function fixture({ seeded = true, throwOnReact = false }: { seeded?: boolean; throwOnReact?: boolean }): {
    readonly calls: string[];
    readonly lines: string[];
    readonly wrapped: MentionHandler;
  } {
    const calls: string[] = [];
    const lines: string[] = [];
    const deps: CaptureReactionDeps = {
      addReaction: async ({ channel, name, ts }) => {
        calls.push(`react:${channel}:${ts}:${name}`);
        if (throwOnReact) {
          throw new Error("reactions.add: not_in_channel");
        }
        return seeded;
      },
      emoji: "eyes",
      // Only the capture emoji is in this set, so the convergence has nothing to retire and these cases stay
      // about the ADD alone — `live/listen/capture.test.ts` covers what a full lifecycle set retires.
      lifecycle: ["eyes"],
      log: ({ line }) => {
        lines.push(line);
      },
      removeReaction: async ({ channel, name, ts }) => {
        calls.push(`unreact:${channel}:${ts}:${name}`);
        return true;
      },
    };
    const handler: MentionHandler = async (mention) => {
      calls.push(`handled:${mention.messageTs}`);
    };
    return { calls, lines, wrapped: withCaptureReaction({ deps, handler }) };
  }

  it("reacts with the configured emoji, on the mention's own channel and message ts", async () => {
    const { calls, wrapped } = fixture({});
    await wrapped(MENTION);
    expect(calls[0]).toBe("react:C_BOT:1785114398.557099:eyes");
  });

  it("reacts BEFORE the handler runs — the whole point of a capture-time signal", async () => {
    const { calls, wrapped } = fixture({});
    await wrapped(MENTION);
    expect(calls).toEqual(["react:C_BOT:1785114398.557099:eyes", "handled:1785114398.557099"]);
  });

  it("still runs the handler when the reaction could not be seeded", async () => {
    const { calls, lines, wrapped } = fixture({ seeded: false });
    await wrapped(MENTION);
    expect(calls).toEqual(["react:C_BOT:1785114398.557099:eyes", "handled:1785114398.557099"]);
    expect(lines).toEqual(["could not react to the tag with :eyes: — continuing without it"]);
  });

  it("still runs the handler when the reaction THROWS — the property that matters most", async () => {
    const { calls, lines, wrapped } = fixture({ throwOnReact: true });
    await wrapped(MENTION);
    expect(calls).toEqual(["react:C_BOT:1785114398.557099:eyes", "handled:1785114398.557099"]);
    expect(lines).toEqual(["reacting to the tag threw — continuing without it: reactions.add: not_in_channel"]);
  });
});
