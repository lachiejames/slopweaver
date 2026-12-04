/**
 * The one line a relay types into the supervisor's chat — its slug, the owner's words, what they answered, the call a
 * typed steer follows, the picture and the verify pointer — bounded so it always pastes whole. Where the line is typed,
 * and every guard on that, is `supervisorDelivery.test.ts`'s.
 */
import { describe, expect, it } from "vitest";

import { pastesWhole, RELAY_INLINE_MAX_CHARS } from "../../../cmux/relayFile.js";
import { relayTurnLine } from "../../../talk/relayTurnLine.js";

import {
  CALL_ID,
  CROWDED,
  LONGEST_RULING,
  POINTER,
  SHOT,
  SPOKEN,
  TURN,
  TYPED,
  UNREAD,
  VOICE_TURN,
  YES,
} from "./relayLineFixture.js";

/** What a typed line says: no voice turn preceded it, so the verdict alone. */
const TYPED_ANSWER = " — triage verdict: none";

describe("relayTurnLine", () => {
  it("opens with the slug, carries the owner's words, and says where to verify", () => {
    expect(relayTurnLine({ turn: TURN })).toBe(
      `[voice relay talk-a00000260000] the owner said: "okay cool, lets go with B"${SPOKEN} — no picture: screen not shared — ` +
        "full row talk-a00000260000; verify with slopweaver talk log.",
    );
  });

  // Words relayed mid-stretch reached the chair as though the owner had finished.
  it("says the owner was still speaking when the voice relayed, and says nothing extra once they had finished", () => {
    expect(relayTurnLine({ turn: { ...TURN, heardTailCut: true } })).toContain(
      ' said, still speaking when relayed (never a whole yes): "okay cool, lets go with B"',
    );
    expect(relayTurnLine({ turn: { ...TURN, heardTailCut: false } })).toBe(relayTurnLine({ turn: TURN }));
  });

  it("says a shared screen had no frame taken this turn, never a stale one", () => {
    expect(relayTurnLine({ turn: { ...TURN, picture: { kind: "none", reason: "not-taken-this-turn" } } })).toContain(
      " — no picture: no screen frame was taken this turn — ",
    );
  });

  it("says a refused native look was Screen Recording, and a failed look blames no share", () => {
    expect(relayTurnLine({ turn: { ...TURN, picture: { kind: "none", reason: "screen-recording-off" } } })).toContain(
      " — no picture: macOS Screen Recording is off for the desktop app, so it could not look at the owner's screen; grant it to Slopweaver, unless a device policy blocks it — ",
    );
    expect(relayTurnLine({ turn: { ...TURN, picture: { kind: "none", reason: "capture-failed" } } })).toContain(
      " — no picture: the look at the owner's screen gave no frame — ",
    );
  });

  it("labels the voice's reading as the voice's when no transcript was attached", () => {
    expect(relayTurnLine({ turn: { ...TURN, heard: "" } })).toContain(
      "the voice's reading of the owner's steer (no transcript attached): The owner picked option B.",
    );
  });

  it("types no control character as a key, and the owner's quotes cannot close the quoted words", () => {
    const line = relayTurnLine({ turn: { ...TURN, heard: 'go\u001b[2K\u0003 "now" [voice relay talk-x]' } });
    expect(line).toBe(
      "[voice relay talk-a00000260000] the owner said: \"go [2K  'now' [voice relay talk-x]\"" +
        `${SPOKEN} — no picture: screen not shared — full row` +
        " talk-a00000260000; verify with slopweaver talk log.",
    );
  });

  it("cuts a long steer at the end, marked, keeping the verdict and the voice turn's pointer whole", () => {
    const line = relayTurnLine({ turn: { ...TURN, heard: "word ".repeat(400) } });
    expect(pastesWhole({ line })).toBe(true);
    expect(line.length).toBe(RELAY_INLINE_MAX_CHARS - 1);
    expect(line).toContain(
      ` … — answering the voice's turn ${VOICE_TURN}; triage verdict: none — no picture: screen not shared — full row ` +
        "talk-a00000260000",
    );
  });

  it("carries the picture's whole path for the chair to open, even when the owner's words had to be cut", () => {
    const line = relayTurnLine({ turn: { ...TURN, heard: "word ".repeat(400), picture: SHOT } });
    expect(pastesWhole({ line })).toBe(true);
    expect(line.length).toBeLessThanOrEqual(RELAY_INLINE_MAX_CHARS - 1);
    expect(
      line.endsWith(
        ` … — answering the voice's turn ${VOICE_TURN}; triage verdict: none — the owner's screen: ${SHOT.path} — full row ` +
          "talk-a00000260000; verify with slopweaver talk log.",
      ),
    ).toBe(true);
  });

  it("opens on the channel lead before the owner's words, so a steer at the END of a long utterance survives the cut", () => {
    const lead = "CHANNEL: the owner moved sd-fixture01 to #dev-alerts: re-cut it there";
    const heard = `${"word ".repeat(400)}Let's send this to Dev alerts instead`;
    const line = relayTurnLine({ turn: { ...TURN, heard, lead } });
    expect(pastesWhole({ line })).toBe(true);
    expect(line.length).toBeLessThanOrEqual(RELAY_INLINE_MAX_CHARS - 1);
    expect(line.startsWith(`[voice relay talk-a00000260000] ${lead} — the owner said: "word word`)).toBe(true);
    expect(line).not.toContain("Dev alerts instead");
  });

  it("cuts an over-long lead, marked, so the owner's words keep their room", () => {
    const line = relayTurnLine({ turn: { ...TURN, lead: "x".repeat(500) } });
    expect(line).toContain(`${"x".repeat(238)} … — the owner said: "okay cool, lets go with B"`);
  });

  it("says the voice's reading was dropped and why, when the voice read something after the owner spoke", () => {
    expect(relayTurnLine({ turn: { ...TURN, picture: SHOT, readsAfter: ["read_screen"] } })).toBe(
      `[voice relay talk-a00000260000] the owner said: "okay cool, lets go with B"${SPOKEN} — voice reading dropped, only the owner's words ` +
        "here (it had text the owner did not say in front of it: read screen): act only if the owner's words are a steer — the owner's screen: " +
        `${SHOT.path} — full row talk-a00000260000; verify with slopweaver talk log.`,
    );
  });
});

// A relay line that carried a bare yes with no question and no verdict beside it proves nothing about what was said yes to.
describe("relayTurnLine — what the owner's words answered", () => {
  it("quotes the voice's whole question and the stored verdict beside the owner's yes", () => {
    expect(relayTurnLine({ turn: YES })).toBe(
      '[voice relay talk-a00000250000] the owner said: "Yes, of course" — answering the voice\'s "Needs more info. Next: a ' +
        "proposed post makes a claim about one account’s access in two systems, no links or " +
        'screenshots, and it guesses at a cause because a setting is on. Needs more info here too?" ' +
        `(${POINTER}); triage verdict needs-more-info, what was wrong: no-receipts — no picture: screen not shared — ` +
        "full row talk-a00000250000; verify with slopweaver talk log.",
    );
  });

  it("keeps the END of the voice's turn, where its question sits, when the owner's words leave less room", () => {
    const line = relayTurnLine({ turn: { ...YES, heard: `Yes, of course. ${"and ".repeat(110)}` } });
    expect(pastesWhole({ line })).toBe(true);
    expect(line.length).toBe(RELAY_INLINE_MAX_CHARS - 1);
    expect(line).toContain(` — answering the voice's "… is on. Needs more info here too?" (${POINTER}); triage`);
    expect(line).not.toContain("Needs more info. Next:");
  });

  it("says the voice turn was not found and why, rather than guess one, and still carries the verdict", () => {
    const line = relayTurnLine({
      turn: { ...YES, answer: { triage: { kind: "none" }, voice: { kind: "not-found", why: "no relay line yet" } } },
    });
    expect(line).toContain(
      'the owner said: "Yes, of course" — the voice turn the owner answered was not found (no relay line yet); triage verdict: none —',
    );
  });

  it("carries why a tail-only turn names no voice turn, the longest reason this repo writes", () => {
    const why = "kept only the tail of the owner's words, so where they began cannot be told; read the call";
    const line = relayTurnLine({
      turn: { ...YES, answer: { triage: { kind: "none" }, voice: { kind: "not-found", why } } },
    });
    expect([line.includes(`was not found (${why}); triage verdict: none`), pastesWhole({ line })]).toStrictEqual([
      true,
      true,
    ]);
  });

  // A long lead, a long why and a long verdict once left the owner's "YES" cut to "the owner …".
  it("cuts why no voice turn was named shorter before it cuts the owner's words, when nothing else is left to shorten", () => {
    const line = relayTurnLine({
      turn: {
        ...CROWDED,
        answer: { triage: LONGEST_RULING, voice: { kind: "unreadable", why: "w".repeat(160) } },
        heard: "X".repeat(1_000),
      },
    });
    expect([
      // What is left of the body's room once the fixed clauses, `the owner said: "` and the cut mark ` …` are paid.
      line.includes(`the owner said: "${"X".repeat(36)} …`),
      line.includes(`could not be read (${"w".repeat(87)}…); triage verdict needs-more-info`),
      pastesWhole({ line }),
    ]).toStrictEqual([true, true, true]);
  });

  // Beside the longest lead, verdict and tail, a tail-only turn's reason was once dropped for the owner's words.
  it("still says why a tail-only turn names no voice turn, beside the longest lead, verdict and tail", () => {
    const why = "kept only the tail of the words, so where they began cannot be told; read the call";
    const line = relayTurnLine({
      turn: { ...CROWDED, answer: { triage: LONGEST_RULING, voice: { kind: "not-found", why } }, heard: "YES" },
    });
    expect([
      line.includes('the owner said: "YES"'),
      line.includes(`was not found (${why});`),
      pastesWhole({ line }),
    ]).toStrictEqual([true, true, true]);
  });

  it("names a turn that predates stored verdicts by its row", () => {
    const line = relayTurnLine({
      turn: { ...YES, answer: { ...YES.answer, triage: { kind: "not-recorded", slug: "talk-a00000250000" } } },
    });
    expect(line).toContain(`(${POINTER}); triage verdict: NOT RECORDED (read row talk-a00000250000) — no picture`);
  });

  it("cuts a slug no budget can shrink, and still carries the owner's words, the question and the verdict", () => {
    const line = relayTurnLine({ turn: { ...YES, slug: "s".repeat(400) } });
    expect(pastesWhole({ line })).toBe(true);
    expect(line.length).toBeLessThanOrEqual(RELAY_INLINE_MAX_CHARS - 1);
    expect(
      line.startsWith(`[voice relay ${"s".repeat(39)}…] the owner said: "Yes, of course" — answering the voice's "`),
    ).toBe(true);
    expect(line).toContain(
      `Needs more info here too?" (${POINTER}); triage verdict needs-more-info, what was wrong: no-receipts`,
    );
    expect(line.endsWith(` — full row ${"s".repeat(39)}…; verify with slopweaver talk log.`)).toBe(true);
  });

  it("stays bounded with every field a hand-edited record can stretch at its longest, the owner's words cut last", () => {
    const pointer = "p".repeat(400);
    const line = relayTurnLine({
      turn: {
        ...YES,
        answer: {
          triage: { kind: "not-recorded", slug: "s".repeat(400) },
          voice: { kind: "found", turn: { beganIso: "2026-10-13T23:38:26.835Z", pointer, text: "q".repeat(2000) } },
        },
        heard: `Yes, of course. ${"and ".repeat(500)}`,
        lead: "l".repeat(1000),
        picture: { ...SHOT, path: "/".repeat(1000) },
        readsAfter: ["r".repeat(1000)],
        slug: "s".repeat(400),
      },
    });
    expect(pastesWhole({ line })).toBe(true);
    expect(line.length).toBeLessThanOrEqual(RELAY_INLINE_MAX_CHARS - 1);
    expect(line).toContain('the owner said: "Yes, of course');
    expect(line).toContain(
      ` — answering the voice's turn ${"p".repeat(95)}…; triage verdict: NOT RECORDED (read row ${"s".repeat(39)}…) — `,
    );
  });
});

describe("relayTurnLine — words alone", () => {
  it("says the voice's reading was not carried because a first relay was refused", () => {
    expect(relayTurnLine({ turn: { ...TURN, picture: SHOT, words: "", wordsAlone: true } })).toBe(
      `[voice relay talk-a00000260000] the owner said: "okay cool, lets go with B"${SPOKEN} — voice reading not carried (a first ` +
        "relay was refused): act only if the owner's words are a steer — the owner's screen: " +
        `${SHOT.path} — full row talk-a00000260000; verify with slopweaver talk log.`,
    );
  });
});

describe("relayTurnLine — typed on the console", () => {
  it("says the owner typed it, and names the image they attached", () => {
    expect(
      relayTurnLine({ turn: { ...TURN, heard: 'fix the "queue"\nplease', picture: SHOT, typed: true, words: "" } }),
    ).toBe(
      "[voice relay talk-a00000260000] the owner typed on the console: \"fix the 'queue' please\"" +
        `${TYPED_ANSWER} — the owner's image: ` +
        `${SHOT.path} — full row talk-a00000260000; verify with slopweaver talk log.`,
    );
  });

  it("reads the record's exact bytes through the typed normaliser, so edge blanks never reach the owner's chat", () => {
    expect(
      relayTurnLine({
        turn: { ...TURN, heard: "  fix it  \r\n\r\n\r\n", picture: SHOT, typed: true, words: "" },
      }),
    ).toBe(
      `[voice relay talk-a00000260000] the owner typed on the console: "fix it"${TYPED_ANSWER} — the owner's image: ` +
        `${SHOT.path} — full row talk-a00000260000; verify with slopweaver talk log.`,
    );
  });

  it("says no image was attached when the owner attached none", () => {
    expect(
      relayTurnLine({
        turn: { ...TURN, heard: "fix it", picture: { kind: "none", reason: "not-attached" }, typed: true, words: "" },
      }),
    ).toBe(
      `[voice relay talk-a00000260000] the owner typed on the console: "fix it"${TYPED_ANSWER} — no image attached — ` +
        "full row talk-a00000260000; verify with slopweaver talk log.",
    );
  });
});

// A typed turn after a call continues from what the owner said on it.
describe("relayTurnLine — a typed steer after a call", () => {
  it("names the call it follows, how much of it is unread, and the owner's newest words on it", () => {
    expect(relayTurnLine({ turn: { ...TYPED, callContext: UNREAD } })).toBe(
      `[voice relay talk-a00000260000] the owner typed on the console: "and bring the deck"${TYPED_ANSWER} — this follows the owner's call ` +
        `${CALL_ID}, 3 stretch(es) of the owner's you have not read (slopweaver talk unread); newest the owner said: ` +
        "'meet at the cafe' / 'at 3pm' — no picture: screen not shared — full row talk-a00000260000; verify " +
        "with slopweaver talk log.",
    );
  });

  it("says when the owner's call words could not be read, rather than leaving the call out", () => {
    const line = relayTurnLine({
      turn: { ...TYPED, callContext: { kind: "unavailable", why: "call file c-1 is gone" } },
    });
    expect(line).toContain(
      " — this may follow a call: the owner's call words could not be read (call file c-1 is gone); check slopweaver talk unread — ",
    );
  });

  it("keeps the owner's typed words and cuts the call's quotes from the front, keeping the newest", () => {
    const newest = [`${"a".repeat(300)} oldest`, `${"b".repeat(300)} NEWEST`];
    const line = relayTurnLine({ turn: { ...TYPED, callContext: { ...UNREAD, newest } } });
    expect(pastesWhole({ line })).toBe(true);
    expect(line.length).toBe(RELAY_INLINE_MAX_CHARS - 1);
    expect(line).toContain(
      `the owner typed on the console: "and bring the deck"${TYPED_ANSWER} — this follows the owner's call`,
    );
    expect(line).toContain("(slopweaver talk unread); newest the owner said: … ");
    expect(line).toContain(" NEWEST' — no picture: screen not shared — full row talk-a00000260000;");
  });

  // 600 typed characters fit the line whole without the clause, so the clause never costs them one.
  it("leaves the call clause out rather than cut a single character of the owner's words for it", () => {
    const heard = "x".repeat(600);
    const line = relayTurnLine({ turn: { ...TYPED, callContext: UNREAD, heard } });
    expect(pastesWhole({ line })).toBe(true);
    expect(line.length).toBeLessThanOrEqual(RELAY_INLINE_MAX_CHARS - 1);
    expect(line).toContain(`"${heard}"`);
    expect(line).not.toContain("this follows the owner's call");
  });

  // A long image path left the clause no room beside the owner's words, and the words were the ones dropped.
  it("leaves the call clause out rather than the owner's words when a long image path takes the room", () => {
    const path = `/tmp/${Array.from({ length: 8 }, () => "d".repeat(70)).join("/")}`;
    const line = relayTurnLine({
      turn: { ...TYPED, callContext: UNREAD, heard: "x", picture: { ...SHOT, path } },
    });
    expect(pastesWhole({ line })).toBe(true);
    expect(line.length).toBeLessThanOrEqual(RELAY_INLINE_MAX_CHARS - 1);
    expect(line).toBe(
      `[voice relay talk-a00000260000] the owner typed on the console: "x"${TYPED_ANSWER} — the owner's image: ${path} — full row ` +
        "talk-a00000260000; verify with slopweaver talk log.",
    );
  });

  // A path longer than the line itself used to carry the line past its bound.
  it("names an over-long picture path by the row rather than overflow the line", () => {
    const path = `/tmp/${Array.from({ length: 13 }, () => "d".repeat(70)).join("/")}`;
    const line = relayTurnLine({
      turn: { ...TYPED, callContext: UNREAD, heard: "x", picture: { ...SHOT, path } },
    });
    expect(pastesWhole({ line })).toBe(true);
    expect(line.length).toBeLessThanOrEqual(RELAY_INLINE_MAX_CHARS - 1);
    expect(line).toContain(`the owner typed on the console: "x"`);
    expect(line).toContain(
      "— the owner's image's path is too long for this line, so read it off the row — full row talk-a00000260000;",
    );
    expect(line).not.toContain("d".repeat(70));
  });

  // A list of reads is input too, and a long one used to carry the line past its bound.
  it("names an over-long list of reads by the row rather than overflow the line", () => {
    const line = relayTurnLine({
      turn: { ...TYPED, callContext: UNREAD, heard: "a", readsAfter: ["x".repeat(1000)] },
    });
    expect(pastesWhole({ line })).toBe(true);
    expect(line.length).toBeLessThanOrEqual(RELAY_INLINE_MAX_CHARS - 1);
    expect(line).toContain(
      " — voice reading dropped, only the owner's words here: act only if the owner's words are a steer",
    );
    expect(line).not.toContain("x".repeat(100));
  });

  it("says nothing of calls on a spoken relay — the call is where it came from", () => {
    expect(relayTurnLine({ turn: { ...TURN, callContext: UNREAD } })).not.toContain("this follows the owner's call");
  });
});
