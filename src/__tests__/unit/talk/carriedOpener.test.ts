/**
 * What a successor is told when the console restarts its predecessor's unfinished turn on it (`talk offer --carried`):
 * the mode's own lines and the quoted exchange, then to wait for that answer — never to answer the owner's last words
 * itself, which the carried turn is already answering.
 */
import { describe, expect, it } from "vitest";

import { callsSince } from "../../../talk/continuityCalls.js";
import { CARRIED_LINES, mintOpener, reconnectOpener, rolloverOpener } from "../../../talk/mintOpener.js";
import { call, continuity, NO_TYPING, SINCE } from "./continuityCallsFixture.js";

const READ = continuity({ calls: callsSince({ calls: [call()], sinceIso: SINCE }) });
const WAIT = CARRIED_LINES.join("\n");

describe("a carried successor's opener", () => {
  it("tells a rollover and a reconnect to wait for the carried answer, in place of answering the owner's last words", () => {
    const rolled = mintOpener({ carried: true, continuity: READ, conversation: NO_TYPING, mode: "rollover" })!;
    const reopened = mintOpener({ carried: true, continuity: READ, conversation: NO_TYPING, mode: "reconnect" })!;
    const answerLine = rolloverOpener({ continuity: READ }).split("\n").at(-1)!;
    expect([
      rolled.includes(WAIT),
      reopened.includes(WAIT),
      rolled.includes(answerLine),
      reopened.includes("Otherwise answer their last words if they went unanswered"),
      rolled.includes("The call before this one"),
      reopened.includes("The dropped call"),
    ]).toEqual([true, true, false, false, true, true]);
    expect(answerLine).toBe(
      "If the owner's last words in it went unanswered, answer them now as the same call; otherwise say NOTHING until they speak.",
    );
  });

  it("leaves an uncarried rollover or reconnect, and the owner's own press, exactly as before", () => {
    expect([
      mintOpener({ carried: false, continuity: READ, conversation: NO_TYPING, mode: "rollover" })!.startsWith(
        rolloverOpener({ continuity: READ }),
      ),
      mintOpener({ continuity: READ, conversation: NO_TYPING, mode: "reconnect" })!.startsWith(
        reconnectOpener({ continuity: READ }),
      ),
      mintOpener({ carried: true, continuity: READ, conversation: NO_TYPING, mode: "fresh" }) ===
        mintOpener({ continuity: READ, conversation: NO_TYPING, mode: "fresh" }),
    ]).toEqual([true, true, true]);
  });
});
