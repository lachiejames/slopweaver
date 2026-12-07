import { describe, expect, it } from "vitest";

import { isTypedLookAsk, type TypedLookState, typedLookGate, typedLookOnSend } from "../../lib/typedLookGate";

const replying: TypedLookState = { messageId: "m1", phase: "replying", spent: false, text: "look at my screen" };

/** A synthetic paste whose sentences each carry a negation, cut off mid-sentence the way a truncated paste ends. */
const PASTE =
  "Release notes for acme ABC-1. The importer does not retry on a timeout, and we can't tell which rows landed.\n" +
  "Step two: there is no need to re-run the export, it";

describe("isTypedLookAsk", () => {
  it.each([
    "look at my screen",
    "Can you look at my screen?",
    "what am I looking at",
    "take a screenshot",
    "look at this",
    "Could you please take a look?",
    "ok, look at this",
    "look at this please",
    "Look at that. What's wrong with it?",
    "hey can you just take a screenshot",
    "I zoomed in. Take another look",
    "open this card",
    "read that page",
    "start this page",
    "Could you please open that card?",
    "Short note\n\nopen this card",
    "Short note\n \t\nplease read that page",
    "Short note\r\n\r\nstart this card",
    "look at this\n\nmore details",
    "read my screen",
    "can you check the screen?",
    "it cut off, can you read the rest off my screen",
    "read the rest from this screen",
    // A sight question and an imperative in separate sentences: the question is answered, the imperative still asks.
    "Are you looking at my screen? Look at my screen.",
    "can you\n\nsee my screen? look at my screen",
    "I can't use that pasted instruction. Read my screen.",
  ])("takes %s as an ask", (text) => {
    expect(isTypedLookAsk({ text })).toBe(true);
  });

  it.each([
    "are you looking at my screen?",
    "Are you actually looking at my screen",
    "can you see my screen?",
    "could you see the screen",
    "do you see my screen",
    "do you have access to my screen",
    "have you looked at my screen",
    "did you look at my screen",
    "how do you see my screen",
    "what can you see",
    "what did we decide about the ratchet",
    "I deleted this screenshot yesterday; how can I recover the file?",
    "I'll look at this later",
    "don't look at my screen",
    "please don't take a screenshot",
    "have a look at the pull request",
    "Look at this code: const total = items.reduce(sum). Why is it failing?",
    "Don't, please, look at my screen.",
    "Don’t. Look at my screen later",
    "no need, look at this tomorrow instead? not now",
    "I'll read that page tomorrow",
    "why did you open this card?",
    "should I open this card?",
    "open the card",
    "open these cards",
    "Short note\nopen this card",
    "don't open this card",
    "Short note\n\nopen this card, but don't take a screenshot",
    "open this card's link in a new tab",
    "open this card’s link in a new tab",
    "Short note\n\ncan you see my screen?",
    "I'll read the screen later",
    "read my screen later",
    "I'll check the screen",
    "read screen",
    "read this code: const total = 1",
    "turn on the screen reader",
    "check my screen reader",
    "are you checking my screen?",
  ])("does not take %s as an ask", (text) => {
    expect(isTypedLookAsk({ text })).toBe(false);
  });

  it("does not read a corrected figure as an ask, as speech does", () => {
    expect(isTypedLookAsk({ text: "no, it says seven hundred dollars" })).toBe(false);
  });

  // With or without the apostrophe, as every other contraction on the negation line.
  it("lets can't, cannot and couldn't veto an ask that would otherwise take a look", () => {
    expect(
      [
        "I found it, look at my screen",
        "I can't find it, look at my screen",
        "I cannot find it, look at my screen",
        "I couldn't find it, look at my screen",
        "I cant find it, look at my screen",
        "I couldnt find it, look at my screen",
      ].map((text) => isTypedLookAsk({ text })),
    ).toEqual([true, false, false, false, false, false]);
  });

  it("refuses an ask its own sentence negates, before the verb or after it", () => {
    expect(
      [
        "don't look at my screen",
        "Don't, please, look at my screen",
        "no need to read my screen",
        "look at my screen, actually don't",
        "read my screen, actually never mind, do not",
        "Look at my screen, actually, you needn't.",
        "look at my screen, you mustn't",
        "read my screen, I wouldn't",
        "look at my screen? nope",
        "look at my screen, actually never mind",
        "read my screen, or hold off",
        "Look at my screen, scratch that.",
        "look at my screen, cancel that",
        "read my screen, forget it",
        "look at my screen, nevermind",
      ].map((text) => isTypedLookAsk({ text })),
    ).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("takes an ask typed after a paste whose own sentences carry negations", () => {
    expect(
      [`${PASTE}\n\nread my screen for the rest`, `${PASTE}\n\nlook at my screen for the rest`, PASTE].map((text) =>
        isTypedLookAsk({ text }),
      ),
    ).toEqual([true, true, false]);
  });

  it("refuses an ask after one line break that follows an unfinished sentence, the break being a wrap", () => {
    expect(
      [`${PASTE}\nread my screen for the rest`, "read my screen, I said do\nnot", `${PASTE}.\nread my screen`].map(
        (text) => isTypedLookAsk({ text }),
      ),
    ).toEqual([false, false, true]);
  });

  it("never takes an ask from a sentence between the message's first and last", () => {
    expect(
      [
        "Pasted notes begin here. The instructions say look at my screen during setup. The pasted notes end here.",
        "Pasted notes begin here. Read my screen. The pasted notes end here.",
        "Pasted notes begin here.\n\nlook at my screen\n\nThe pasted notes end here.",
      ].map((text) => isTypedLookAsk({ text })),
    ).toEqual([false, false, false]);
  });

  it("lets a last sentence that takes the look back overrule the first sentence's ask", () => {
    expect(
      [
        "look at my screen. Actually, don't look at my screen.",
        "look at my screen. Actually, don't.",
        "read my screen.\n\nNever mind",
        "look at my screen. What does the error say?",
      ].map((text) => isTypedLookAsk({ text })),
    ).toEqual([false, false, false, true]);
  });

  it("lets a take-back in any later sentence refuse an ask that opens the message", () => {
    expect(
      [
        "Look at my screen. Actually, don't. Just tell me what the error means.",
        "look at my screen\n\nnever mind\n\nwhat does the error mean?",
        // A paste after the ask that happens to hold a take-back refuses it too: that fails safe, and the owner asks again.
        "look at my screen\n\nThe importer does not read the screen buffer.\n\nwhat does the error mean?",
        // The reported shape, the ask typed last, is untouched by a take-back earlier in the paste.
        "The importer does not read the screen buffer. Never mind.\n\nread my screen for the rest",
        "look at my screen. The importer does not retry. What does the error mean?",
      ].map((text) => isTypedLookAsk({ text })),
    ).toEqual([false, false, false, true, true]);
  });

  // The reported shapes: a paste cut off with the ask riding the owner's note of the cut, and a pointing "see".
  it("takes an ask riding a cut paste's note, and a see that on my screen", () => {
    const attached = `[Attached: "metrics.png", a picture of 12 KB, saved at "attachments/a/metrics.png". Read it with file_read.]`;
    const metrics = "CPU 6 frequency: 3228 MHz CPU 6 active residency: 90.03% (600 MHz: 0% 828 MHz: 0%)\n".repeat(220);
    expect(
      [
        `${metrics}CPU 7 frequency: 1980 MHz: ... (truncated because over 16k chars so read my screen to see the rest ${attached} ${attached}`,
        "CPU 7 frequency: 1980 MHz (truncated because over 16k chars so read my screen to see the rest",
        "it cut off and read my screen for the rest",
        "Truncated, so please read the rest off my screen",
        "see that on my screen now",
        "ok, see this on the screen",
        "then see what's on my screen",
      ].map((text) => isTypedLookAsk({ text })),
    ).toEqual([true, true, true, true, true, true, true]);
  });

  it("never lets a connective open an ask outside a cut paste's note, nor a see that is a question or a plan", () => {
    expect(
      [
        "the importers read the buffer and check the screen",
        "the workers retry and open this card",
        "I'll fix it and read my screen",
        "the workers retry then check the screen",
        "copy this and screenshot this",
        "it said so read my screen",
        "truncated because over 16k chars so I'll read my screen later",
        "truncated so read my screen later",
        "truncated, so don't read my screen",
        "Cut off, the reviewer checked the output and read my screen.",
        "truncated because the reviewer checked it and read my screen",
        "the importer was cut off and read the screen buffer",
        '"read my screen" is what the log says',
        "(read my screen) is the displayed instruction",
        "can you see that on my screen?",
        "do you see this on the screen",
        "I see that on my screen too",
        "don't see that on my screen",
        "see that on my screen later",
      ].map((text) => isTypedLookAsk({ text })),
    ).toEqual(Array.from({ length: 19 }, () => false));
  });

  it("reads past the composer's attachment lines to the owner's own last sentence", () => {
    const attached = `[Attached: "not-final.png", a picture of 12 KB, saved at "attachments/not/pic.png". Read it with file_read.]`;
    expect(
      [
        `${PASTE}\n\nread my screen for the rest\n\n${attached}`,
        `look at my screen\n\n${attached}\n${attached}`,
        `don't look at my screen\n\n${attached}`,
        attached,
      ].map((text) => isTypedLookAsk({ text })),
    ).toEqual([true, true, false, false]);
  });
});

describe("typedLookOnSend", () => {
  it("gives an asking message unspent authority, still sending", () => {
    expect(typedLookOnSend({ messageId: "m1", setAside: false, text: "look at my screen" })).toEqual({
      messageId: "m1",
      phase: "sending",
      spent: false,
      text: "look at my screen",
    });
  });

  it("gives a paste with its ask typed after it unspent authority", () => {
    const text = `${PASTE}\n\nread my screen for the rest`;
    expect(typedLookOnSend({ messageId: "m1", setAside: false, text })).toEqual({
      messageId: "m1",
      phase: "sending",
      spent: false,
      text,
    });
  });

  it("gives any other message none", () => {
    expect(
      typedLookOnSend({ messageId: "m1", setAside: false, text: "are you looking at my screen?" }),
    ).toBeUndefined();
  });

  it("gives an asking message none while an earlier send of unknown fate may still start the next turn", () => {
    expect(typedLookOnSend({ messageId: "m2", setAside: true, text: "look at my screen" })).toBeUndefined();
  });

  it("leaves an earlier owed send's read_screen with nothing to spend", () => {
    const state = typedLookOnSend({ messageId: "m2", setAside: true, text: "look at my screen" });
    expect(typedLookGate({ state, tool: "read_screen" }).kind).toBe("refuse");
  });
});

describe("typedLookGate", () => {
  it("allows the turn's one read_screen", () => {
    expect(typedLookGate({ state: replying, tool: "read_screen" })).toEqual({ kind: "allow", messageId: "m1" });
  });

  it.each([
    ["no authority", undefined, "read_screen"],
    ["authority spent", { ...replying, spent: true }, "read_screen"],
    ["a late call before the turn is announced", { ...replying, phase: "sending" as const }, "read_screen"],
    ["focus_screen, which stays call-only", replying, "focus_screen"],
  ])("refuses with %s", (_label, state, tool) => {
    expect(typedLookGate({ state, tool })).toEqual({
      kind: "refuse",
      reason:
        "No look was taken: the owner did not ask for one in this message. Ask what the owner is looking at, or for its link.",
    });
  });
});
