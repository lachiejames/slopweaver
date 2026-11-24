/*
 * Which of the owner's words end on the code word "over". The first four are spoken phrasings; the rest are the edges of the pattern and the ordinary phrases ending on "over".
 */
import { describe, expect, it } from "vitest";

import { endsOnOver } from "../../lib/overWord";

describe("endsOnOver", () => {
  it.each([
    " Uh, the second one. Over",
    " Okay, um, well, I think that's enough so I'm going to stop now. Over",
    " but because I wanted that to be ready for every week after over",
    " And now you still won't answer me when I use the code word. Come on. Over",
    "over",
    "OVER.",
    "that's all from me, over…  ",
    "It’s over. Over",
    "one sec. Over",
  ])("hears the code word in %j", (text) => {
    expect(endsOnOver({ text })).toBe(true);
  });

  it.each([
    "",
    "over voice",
    "let's start over",
    "it's over",
    "It’s over.",
    "it is over",
    "game over",
    "the logs were all over",
    "hand it over",
    "moreover",
    "a hangover",
  ])("hears no code word in %j", (text) => {
    expect(endsOnOver({ text })).toBe(false);
  });
});
