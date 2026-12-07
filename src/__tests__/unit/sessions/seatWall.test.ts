/** Seat walls: what a live seat's screen shows that it cannot answer through, and every near miss that is no wall. */
import { describe, expect, it } from "vitest";

import { detectSeatWall, SEAT_WALL_TAIL_LINES, screenShowsLoggedOut } from "../../../sessions/seatWall.js";

/*
 * Every screen below is ONE string literal, rows joined by `\n`, never an array `.join`ed: a case moved here from
 * `seatRecovery.test.ts` is credited by `test-enshittification` only when nothing beside it runs code at load
 * (`src/devLint/testCaseRegistration.ts`), and a `.join` call does.
 */

/** The banner measured on `workspace:9`, under Claude Code's prompt box. */
const LOGGED_OUT_SCREEN =
  "╭────────────────────────────────────────╮\n│ >                                      │\n╰────────────────────────────────────────╯\n  Not logged in · Please run /login";

/**
 * The banner as Claude Code 2.1.289 drew it, read off a seat booted with an empty `CLAUDE_CONFIG_DIR`:
 * right-aligned on the mode row under the prompt, rather than a line of its own.
 */
const RIGHT_ALIGNED_SCREEN =
  "───────────────────────────────────────────────────────────────────────────────────────────────────\n❯ \n───────────────────────────────────────────────────────────────────────────────────────────────────\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents                  Not logged in · Run /login";

/** The same banner on its own row above the prompt box, as a walled chair drew it. */
const ABOVE_RULE_SCREEN =
  "⏺ Understood. I will wait for the reoriented instruction and run exactly that command with its\n  attempt id.\n                                                                       Not logged in · Run /login\n───────────────────────────────────────────────────────────────────────────────────────────────────\n❯ \n───────────────────────────────────────────────────────────────────────────────────────────────────\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents";

/** The retry line two bot workers rendered byte for byte (`claude/limitBanner.ts`). */
const LIMIT_LINE = "✻ Weekly limit reached · Retrying in 5h (Sep 13 at 8am) · attempt 1/300";

/** A limit-walled seat: the spinner line ({@link LIMIT_LINE}) above the prompt box. */
const LIMIT_SCREEN =
  "✻ Weekly limit reached · Retrying in 5h (Sep 13 at 8am) · attempt 1/300\n\n╭────────────────────────────────────────╮\n│ >                                      │\n╰────────────────────────────────────────╯\n  ? for shortcuts";

/** Claude Code's subscription refusal exactly as a walled chair's transcript recorded it (`isApiErrorMessage`). */
const SUBSCRIPTION_REFUSAL =
  "Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly), or use an Anthropic API key instead";

/** A walled chair as the owner screenshotted it: the refusal, wrapped, above an empty composer's placeholder. */
const SUBSCRIPTION_SCREEN =
  "❯ [voice batch] the owner went quiet two minutes after 1 stretch(es) and 1 relay(s)\n\n⏺ Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at\n  https://claude.ai/settings/billing (if you just paid, try again shortly), or use an Anthropic API key instead\n                                                                          ✔ Update installed · /restart to apply\n────────────────────────────────────────────────────────────────────────────────────────────────────────────────\n❯ Once fixed, resend your message\n────────────────────────────────────────────────────────────────────────────────────────────────────────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)";

describe("screenShowsLoggedOut", () => {
  it("reads the measured banner as logged out", () => {
    expect(screenShowsLoggedOut({ screen: LOGGED_OUT_SCREEN })).toBe(true);
  });

  it("rejoins a login banner a narrow pane hard-wrapped onto the next row", () => {
    const screen = [
      "╭────────────────╮",
      "│ >              │",
      "╰────────────────╯",
      "  Not logged in ·",
      "Please run /login",
    ];
    expect(screenShowsLoggedOut({ screen: screen.join("\n") })).toBe(true);
  });

  it("rejoins a login banner wrapped across three rows by a narrower pane", () => {
    const screen = ["╭──────────╮", "│ >        │", "╰──────────╯", "  Not logged", "in · Please", "run /login"];
    expect(screenShowsLoggedOut({ screen: screen.join("\n") })).toBe(true);
  });

  it("does not read a signed-in prompt as logged out", () => {
    expect(screenShowsLoggedOut({ screen: "│ > \n  ? for shortcuts" })).toBe(false);
  });

  it("reads the banner Claude Code 2.1.289 right-aligns on the mode row as logged out", () => {
    expect(screenShowsLoggedOut({ screen: RIGHT_ALIGNED_SCREEN })).toBe(true);
  });

  it("does not read a mode row that mentions the banner mid-row, with no padding before it", () => {
    const screen = ["─────", "❯ ", "─────", "  ⏵⏵ auto mode on · Not logged in · Run /login is the old wall"];
    expect(screenShowsLoggedOut({ screen: screen.join("\n") })).toBe(false);
  });

  it("reads the banner 2.1.289 moves onto its own row above the prompt box when the mode row is full", () => {
    expect(screenShowsLoggedOut({ screen: ABOVE_RULE_SCREEN })).toBe(true);
  });

  it("does not read an indented transcript quote of the banner, standing alone above the prompt box", () => {
    const rule = "────────────────────";
    const screen = [
      "⏺ The exact banner text was:",
      "        Not logged in · Run /login",
      rule,
      "❯ ",
      rule,
      "  ⏵⏵ auto mode on",
    ];
    expect(screenShowsLoggedOut({ screen: screen.join("\n") })).toBe(false);
  });

  it("does not read a transcript row quoting the banner above the prompt box", () => {
    const screen = [
      "  Not logged in · Run /login is what the seat showed",
      "─────",
      "❯ ",
      "─────",
      "  ⏵⏵ auto mode on",
    ];
    expect(screenShowsLoggedOut({ screen: screen.join("\n") })).toBe(false);
  });
});

describe("detectSeatWall", () => {
  it("reads the measured login banner as a logged-out wall", () => {
    expect(detectSeatWall({ screen: LOGGED_OUT_SCREEN })).toStrictEqual({ kind: "logged-out" });
  });

  it("reads the measured weekly-limit retry line as a limit wall, carrying the line exactly", () => {
    expect(detectSeatWall({ screen: LIMIT_SCREEN })).toStrictEqual({ banner: LIMIT_LINE, kind: "limit-retrying" });
  });

  it("reads a healthy working screen as no wall", () => {
    expect(detectSeatWall({ screen: "⏺ Reading src/sessions/seatRecovery.ts\n│ > \n  ? for shortcuts" })).toBe(
      undefined,
    );
  });

  it("reads an unreadable screen as no wall — the shell reports the read failure itself", () => {
    expect(detectSeatWall({ screen: undefined })).toBe(undefined);
  });

  it("names the login wall when a screen somehow shows both", () => {
    expect(detectSeatWall({ screen: `${LIMIT_SCREEN}\n  Not logged in · Please run /login` })).toStrictEqual({
      kind: "logged-out",
    });
  });

  it("ignores the login banner quoted far above the prompt, in a transcript that is discussing it", () => {
    const quoted = [
      "⏺ the seat showed: Not logged in · Please run /login",
      ...Array.from({ length: SEAT_WALL_TAIL_LINES }, (_, index) => `line ${String(index)}`),
    ].join("\n");
    expect(detectSeatWall({ screen: quoted })).toBe(undefined);
  });

  it("ignores the limit line quoted far above the prompt, in a transcript that is discussing it", () => {
    const quoted = [
      `⏺ two seats sat on: ${LIMIT_LINE}`,
      ...Array.from({ length: SEAT_WALL_TAIL_LINES }, (_, index) => `line ${String(index)}`),
    ].join("\n");
    expect(detectSeatWall({ screen: quoted })).toBe(undefined);
  });

  it("ignores the login banner quoted just ABOVE the live prompt, inside the tail", () => {
    const quoted = [
      "⏺ The previous report quoted:",
      "  Not logged in · Please run /login",
      "╭────────────────────────╮",
      "│ >                      │",
      "╰────────────────────────╯",
      "  ? for shortcuts",
    ].join("\n");
    expect(detectSeatWall({ screen: quoted })).toBe(undefined);
  });

  it("ignores the limit line quoted just above the live prompt, bulleted or indented", () => {
    const quoted = [`⏺ ${LIMIT_LINE}`, `  ${LIMIT_LINE}`, "│ >                      │", "  ? for shortcuts"].join("\n");
    expect(detectSeatWall({ screen: quoted })).toBe(undefined);
  });

  it("reads no login wall when transcript lines stand below the prompt — not the measured shape", () => {
    expect(detectSeatWall({ screen: "│ > │\n⏺ Quoted banner:\n  Not logged in · Please run /login" })).toBe(undefined);
  });

  it("reads no login wall on a screen with no prompt line — whatever it is, it is not a Claude Code prompt", () => {
    expect(detectSeatWall({ screen: "  Not logged in · Please run /login" })).toBe(undefined);
  });

  it("reads the spinner under an echoed pickup prompt and above the live one, as a spawned seat draws it", () => {
    const screen = ["❯ slopweaver handover resume a-doc", LIMIT_LINE, "────────", "❯ ", "────────", "  ⏵⏵ bypass"].join(
      "\n",
    );
    expect(detectSeatWall({ screen })).toStrictEqual({ banner: LIMIT_LINE, kind: "limit-retrying" });
  });

  it("reads no limit wall from a column-0 quote that is not a spinner glyph", () => {
    const screen = [
      "# Weekly limit reached · Retrying in 5h (quoted example)",
      "╭────────────────────╮",
      "│ >                  │",
      "╰────────────────────╯",
      "  ? for shortcuts",
    ].join("\n");
    expect(detectSeatWall({ screen })).toBe(undefined);
  });

  it("reads no limit wall from a `* ` bullet quoting the banner without the retry counter", () => {
    const screen = ["* Weekly limit reached · Retrying in 5h (quoted example)", "────────", "❯ ", "────────"].join(
      "\n",
    );
    expect(detectSeatWall({ screen })).toBe(undefined);
  });

  it("reads no limit wall from a spinner that transcript has since been drawn beneath", () => {
    const screen = [LIMIT_LINE, "⏺ Picked the turn back up.", "────────", "❯ ", "────────"].join("\n");
    expect(detectSeatWall({ screen })).toBe(undefined);
  });

  it("rejoins a spinner a narrow pane hard-wrapped, its retry counter on the next row", () => {
    const screen = [
      "✻ Weekly limit reached · Retrying in 5h (Sep",
      "  13 at 8am) · attempt 1/300",
      "  ⎿  Tip: /usage shows your limits",
      "────────",
      "❯ ",
      "────────",
    ].join("\n");
    expect(detectSeatWall({ screen })).toStrictEqual({ banner: LIMIT_LINE, kind: "limit-retrying" });
  });

  it("reads the spinner through the tip Claude Code indents beneath it", () => {
    const screen = [LIMIT_LINE, "  ⎿  Tip: /usage shows your limits", "", "────────", "❯ ", "────────"].join("\n");
    expect(detectSeatWall({ screen })).toStrictEqual({ banner: LIMIT_LINE, kind: "limit-retrying" });
  });

  it("reads no limit wall from a spinner line BELOW the live prompt, where Claude Code never draws one", () => {
    expect(detectSeatWall({ screen: `│ >                  │\n${LIMIT_LINE}` })).toBe(undefined);
  });
});

describe("detectSeatWall — the subscription refusal", () => {
  it("reads the measured subscription refusal over its placeholder as a subscription wall", () => {
    expect(detectSeatWall({ screen: SUBSCRIPTION_SCREEN })).toStrictEqual({ kind: "subscription-refused" });
  });

  it("reads a refusal a narrower pane wrapped across four rows, and one drawn with a plain ● bullet", () => {
    const wrapped = [
      "⏺ Claude Code can't use your Claude subscription, usually because a",
      "  payment is past due · Pay or renew at https://claude.ai/settings/billing",
      "  (if you just paid, try again shortly), or use an Anthropic API key",
      "  instead",
      "────────",
      "❯ Once fixed, resend your message",
      "────────",
    ].join("\n");
    expect([wrapped, wrapped.replace("⏺", "●")].map((screen) => detectSeatWall({ screen }))).toStrictEqual([
      { kind: "subscription-refused" },
      { kind: "subscription-refused" },
    ]);
  });

  it("reads no subscription wall once someone has typed into the composer", () => {
    const typed = SUBSCRIPTION_SCREEN.replace(
      "❯ Once fixed, resend your message",
      "❯ Once fixed, resend your message and tell me",
    );
    expect(typed).toContain("and tell me");
    expect(detectSeatWall({ screen: typed })).toBe(undefined);
  });

  it("reads no subscription wall once the composer has lost its placeholder", () => {
    const relaunched = SUBSCRIPTION_SCREEN.replace("❯ Once fixed, resend your message", "❯ ");
    expect(relaunched).toContain(`⏺ ${SUBSCRIPTION_REFUSAL.slice(0, 60)}`);
    expect(detectSeatWall({ screen: relaunched })).toBe(undefined);
  });

  it("reads no subscription wall from the placeholder under a DIFFERENT error", () => {
    const screen = SUBSCRIPTION_SCREEN.replace(
      "Claude Code can't use your Claude subscription",
      "Prompt is too long for this model",
    );
    expect(screen).toContain("❯ Once fixed, resend your message");
    expect(detectSeatWall({ screen })).toBe(undefined);
  });

  it("reads no subscription wall from a reply quoting the refusal mid-sentence", () => {
    const screen = [
      `⏺ The chair showed this: ${SUBSCRIPTION_REFUSAL}`,
      "────────",
      "❯ Once fixed, resend your message",
      "────────",
    ].join("\n");
    expect(detectSeatWall({ screen })).toBe(undefined);
  });

  it("reads no subscription wall when transcript has been drawn beneath the refusal", () => {
    const screen = SUBSCRIPTION_SCREEN.replace(
      "                                                                          ✔ Update",
      "⏺ Picked the turn back up.\n                                                                          ✔ Update",
    );
    expect(screen).toContain("⏺ Picked the turn back up.");
    expect(detectSeatWall({ screen })).toBe(undefined);
  });

  it("reads no subscription wall when transcript stands BELOW the placeholder prompt — not the measured shape", () => {
    const below = ["⏺", "●"].map((bullet) => `${SUBSCRIPTION_SCREEN}\n${bullet} Picked the turn back up.`);
    expect(below[1]).toContain("❯ Once fixed, resend your message");
    expect(below.map((screen) => detectSeatWall({ screen }))).toStrictEqual([undefined, undefined]);
  });
});
