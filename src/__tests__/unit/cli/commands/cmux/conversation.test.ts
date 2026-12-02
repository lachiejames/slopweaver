/**
 * The Messenger's `cmux` paths before they reach the app: a conversation lives only in an app card and takes none of
 * the flags that steer a typed-in line, `follow --after` is a whole cursor from 0, and every refusal here exits as a
 * usage error without opening the socket.
 */
import { describe, expect, it } from "vitest";

import {
  conversationFlagRefusal,
  followAskOf,
  followCursorOf,
  runCmuxFollow,
} from "../../../../../cli/commands/cmux/conversation.js";
import { parseCmuxArgs } from "../../../../../cli/commands/cmux/core.js";
import { EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import { unwrap } from "../../../../../lib/result.js";

describe("conversationFlagRefusal", () => {
  it("lets an app send with only its own flags through", () => {
    const parsed = unwrap(
      parseCmuxArgs({
        rest: ["hi", "--workspace", "app:0b5e", "--harness", "app", "--message-id", "k1"],
        verb: "send",
      }),
    );
    expect(conversationFlagRefusal({ foreign: ["--delivery", "--surface"], parsed, verb: "send" })).toEqual([]);
  });

  it("refuses the cmux harness, named or by default", () => {
    const refusal = ["cmux send: a Messenger conversation lives only in a desktop app card, so pass --harness app"];
    const named = unwrap(parseCmuxArgs({ rest: ["hi", "--harness", "cmux"], verb: "send" }));
    const unnamed = unwrap(parseCmuxArgs({ rest: ["hi"], verb: "send" }));
    expect([
      conversationFlagRefusal({ foreign: [], parsed: named, verb: "send" }),
      conversationFlagRefusal({ foreign: [], parsed: unnamed, verb: "send" }),
    ]).toEqual([refusal, refusal]);
  });

  it("names every flag a conversation does not take", () => {
    const parsed = unwrap(
      parseCmuxArgs({ rest: ["hi", "--harness", "app", "--interrupt", "--surface", "s:1"], verb: "send" }),
    );
    expect(
      conversationFlagRefusal({ foreign: ["--delivery", "--interrupt", "--surface"], parsed, verb: "send" })[0],
    ).toBe("cmux send: a Messenger conversation takes none of --interrupt, --surface");
  });
});

describe("followCursorOf", () => {
  it("reads an absent cursor as 0 and a whole number as itself", () => {
    expect([
      followCursorOf({ value: undefined }),
      followCursorOf({ value: "0" }),
      followCursorOf({ value: "12" }),
    ]).toEqual([0, 0, 12]);
  });

  it("refuses a negative, fractional, empty or worded cursor", () => {
    expect(["-1", "1.5", "", "twelve"].map((value) => followCursorOf({ value }))).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("followAskOf", () => {
  it("asks for the card's id, the cursor and whether to print history once", () => {
    const ask = ({ rest }: { rest: readonly string[] }) =>
      followAskOf({ parsed: unwrap(parseCmuxArgs({ rest, verb: "follow" })) });
    expect([
      ask({ rest: ["app:0b5e", "--harness", "app", "--after", "12"] }),
      ask({ rest: ["0b5e", "--harness", "app", "--history"] }),
    ]).toEqual([
      { after: 12, history: false, kind: "ask", sessionId: "0b5e" },
      { after: 0, history: true, kind: "ask", sessionId: "0b5e" },
    ]);
  });
});

describe("runCmuxFollow", () => {
  const follow = ({ rest }: { rest: readonly string[] }) =>
    runCmuxFollow(["node", "slopweaver", "cmux", "follow", ...rest]);

  it("refuses, before the socket, the cmux harness, a missing or second handle, a bad cursor and --history with --after", async () => {
    const codes = [
      await follow({ rest: ["app:0b5e"] }),
      await follow({ rest: ["--harness", "app"] }),
      await follow({ rest: ["app:0b5e", "app:1c6f", "--harness", "app"] }),
      await follow({ rest: ["app:0b5e", "--harness", "app", "--after", "-1"] }),
      await follow({ rest: ["app:0b5e", "--harness", "app", "--history", "--after", "3"] }),
    ];
    expect(codes).toEqual([EXIT_USAGE, EXIT_USAGE, EXIT_USAGE, EXIT_USAGE, EXIT_USAGE]);
  });
});
