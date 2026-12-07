/**
 * Seat walls — pure: what a live seat's SCREEN shows that it cannot answer through. Only concrete banners count, never
 * quiet time, hook state or a plan reading, because what this feeds closes or relaunches a workspace. What re-seats a
 * walled seat is `./seatRecovery.ts`; `fleet resume`, `cmux reseat` and `session watch` read the same detector.
 *
 * ## The three walls
 *
 * **Logged out.** `cmux spawn` boots a seat whose plan holds a setup token on that token, handed in on file
 * descriptor 3 (`../claude/seatPinning.ts`'s `bootEnvPrefix`) against a credential store that deliberately holds
 * nothing, and any other seat on its plan's store (`../claude/seatToken.ts` `seatCredential`). With cmux's own
 * restore on, a restart re-runs a bare `claude` in every workspace with no descriptor, so a token seat comes up
 * reading `Not logged in · Please run /login` and cannot resume. MEASURED:
 * one seat read exactly that, and eighteen more had all reopened the same way.
 *
 * **Limit retrying.** A seat whose plan spent its window sits on Claude Code's own retry spinner —
 * `✻ Weekly limit reached · Retrying in 5h …` — alive, reading busy to every hook, and answering nothing for
 * hours (`../claude/limitBanner.ts` carries the measured line and its matcher). The owner's rule is to nudge or respawn a
 * limit-hit seat, never leave it retrying — after two seats, the console
 * archive port and the live Slack loop, sat on a plan at 100% of its week until the chair re-seated both by
 * hand. A respawn is the move because `cmux spawn`'s plan routing picks a plan with headroom; sending the
 * stuck prompt anything cannot move it off the spent one.
 *
 * **Subscription refused.** A seat whose plan's subscription Claude Code refuses ends every turn on
 * `Claude Code can't use your Claude subscription, usually because a payment is past due …` over an empty composer
 * reading `Once fixed, resend your message`, and reads `idle` to every hook. Every message earns the same refusal, so
 * only a relaunch, routed afresh, moves it.
 */
import { detectLimitRetryBanner } from "../claude/limitBanner.js";

/**
 * How many of a screen's last non-blank lines a wall is looked for in.
 *
 * Claude Code draws `Not logged in · Please run /login` under its prompt box and its retry spinner just above
 * it, both among the last few lines of the surface. Bounding the search keeps a transcript that merely QUOTES
 * either line higher up — this very issue being discussed in a seat, say — from reading as a walled seat.
 */
export const SEAT_WALL_TAIL_LINES = 12;

/**
 * The banner a logged-out Claude Code session shows, matched on its stable words rather than the separator, and
 * only as the WHOLE of its line: Claude Code draws it alone, indented, under the prompt box.
 */
const LOGGED_OUT_LINE = /^\s*Not logged in\b[^\n]*\/login\b/i;

/**
 * The same banner as Claude Code 2.1.289 draws it: RIGHT-ALIGNED at the end of the mode row under the prompt, after
 * a run of padding — `  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents      Not logged in · Run /login`.
 * MEASURED on a seat booted with an empty `CLAUDE_CONFIG_DIR`: the own-line shape above matched nothing,
 * so `cmux reseat --all --dry-run` read the walled seat as clear. The padding and the end of the row are both
 * required, so a sentence that merely mentions the banner mid-row does not count.
 */
const RIGHT_ALIGNED_LOGGED_OUT = /\S {2,}Not logged in\b[^\n]*\/login\s*$/i;

/**
 * The same banner where 2.1.289 draws it once the mode row is full: right-aligned on a row of its OWN directly above
 * the prompt box's top rule. MEASURED (drill X2): with `· ← for agents` on the mode row the banner moved
 * up there, the reader saw only the footer, and `fleet resume` nudged a logged-out supervisor for its whole wait.
 * The words alone are not enough: {@link bannerRightAlignedAboveRule} also wants the row RIGHT-ALIGNED to the rule.
 */
const ABOVE_RULE_LOGGED_OUT = /^ +Not logged in\b[^\n]*\/login\s*$/i;

/** The prompt box's top rule. */
const RULE_LINE = /^─+\s*$/;

/**
 * How far short of the rule's right end the banner may stop. MEASURED (drill X2): the banner ended two
 * columns short of a 99-column rule — `slopweaver cmux read-screen --workspace <walled seat>`.
 */
const RIGHT_EDGE_SLACK = 4;

/**
 * Whether a row above the prompt box is Claude Code's own right-aligned banner rather than a transcript quoting it:
 * the banner is padded across at least half the rule and ends at its right edge (an eight-space
 * transcript quote two rows above the prompt read as a wall when indentation was the whole test). RESIDUE, stated:
 * a reply that reproduces the banner byte for byte, padded to the right edge, as the last row above the
 * prompt is indistinguishable on screen. Tightening further would risk missing a real wall, which stalls a whole
 * recovery; the false read costs one in-place reseat that keeps the seat's context.
 */
function bannerRightAlignedAboveRule({ row, rule }: { row: string; rule: string }): boolean {
  if (!ABOVE_RULE_LOGGED_OUT.test(row)) {
    return false;
  }
  const width = rule.trimEnd().length;
  const indent = row.length - row.trimStart().length;
  return indent * 2 >= width && row.trimEnd().length >= width - RIGHT_EDGE_SLACK;
}

/** A line only the transcript draws: an assistant or tool bullet, or a tool result. */
const TRANSCRIPT_LINE = /^\s*(?:⏺|⎿)/;

/** The live input line — `│ >` inside the prompt box, or a bare `>` / `❯` prompt. */
const PROMPT_LINE = /^\s*(?:│\s*)?[>❯](?:\s|$)/;

/**
 * Claude Code's retry spinner as it draws it: one of its own animation glyphs at column 0, then the banner, ending
 * on the retry counter it ticks (`· attempt 1/300`, `limitBanner.ts`'s capture). An ALLOWLIST: a
 * denylist of transcript prefixes let a quoted line through, and a glyph alone let a `* ` bullet through.
 */
const LIVE_SPINNER_LINE = /^[·✢✳✶✻✽*] [^\n]*·\s*attempt \d+\/\d+\s*$/;

/**
 * A line the walk up from the prompt passes over: blank, indented (a tip or todo under the spinner), or a rule or
 * box edge of the prompt itself. Anything else at column 0 is the nearest thing Claude Code drew above its prompt.
 */
const UNDER_SPINNER_LINE = /^(?:\s|[─╭╰]|$)/;

/** A row that continues the one above it: indented text a narrow pane hard-wrapped, never a `⎿` tip or a rule. */
const WRAPPED_CONTINUATION = /^\s+(?![⎿─\s])\S/;

/**
 * One drawn line, rejoined: the row at `start` plus every hard-wrapped continuation row directly beneath it, so a
 * spinner whose retry counter a narrow pane pushed onto the next row still reads whole.
 */
function rejoinWrapped({ rows, start }: { rows: readonly string[]; start: number }): string {
  const continuation = rows.slice(start + 1).findIndex((row) => !WRAPPED_CONTINUATION.test(row));
  const end = continuation === -1 ? rows.length : start + 1 + continuation;
  return rows
    .slice(start, end)
    .map((row, index) => (index === 0 ? row.trimEnd() : row.trim()))
    .join(" ");
}

/**
 * The start of Claude Code's subscription refusal, which it records as an assistant error message:
 * `Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at …`.
 * MEASURED: three of them in a walled chair's own transcript, and the string is in Claude Code 2.1.337
 * (`strings -n 20 ~/.local/share/claude/versions/2.1.337 | grep "use your Claude subscription"`).
 */
const SUBSCRIPTION_REFUSAL_START = /^[⏺●] Claude Code can't use your Claude subscription\b/u;

/**
 * The empty composer's placeholder after that refusal — `❯ Once fixed, resend your message`, the whole of the live
 * prompt line. Claude Code shows it for several error classes (`strings` on 2.1.337 maps fix_setup, switch_model and
 * make_room to it), so it is a witness beside the refusal, never one alone.
 */
const RESEND_PLACEHOLDER_PROMPT = /^\s*(?:│\s*)?[>❯]\s+Once fixed, resend your message\s*(?:│\s*)?$/u;

/** A transcript row in either bullet the refusal is matched in, or a tool result: never drawn below the live prompt. */
const TRANSCRIPT_ROW_EITHER_BULLET = /^\s*(?:⏺|●|⎿)/u;

/** What stops a live seat from answering, as its screen shows it. */
export type SeatWall =
  /** `Not logged in · Please run /login` — neither a working setup token nor a signed-in store. */
  | { readonly kind: "logged-out" }
  /** Claude Code's usage-limit retry spinner; `banner` is the line exactly as the screen drew it. */
  | { readonly kind: "limit-retrying"; readonly banner: string }
  /**
   * Claude Code's refusal of the plan's subscription, standing as the last thing drawn above an empty composer. Every
   * message sent to the seat earns the same refusal, so only a relaunch, routed afresh, moves it.
   */
  | { readonly kind: "subscription-refused" };

/** The screen's last {@link SEAT_WALL_TAIL_LINES} non-blank lines. */
function screenTail({ screen }: { screen: string }): readonly string[] {
  return screen
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .slice(-SEAT_WALL_TAIL_LINES);
}

/**
 * Whether a screen shows a Claude Code session that is not logged in.
 *
 * The banner must stand BELOW the live prompt line, where Claude Code draws it — a line of its own, or right-aligned
 * at the end of the mode row as 2.1.289 draws it — or, the one exception, right-aligned on its own row directly above
 * the prompt box's top rule, where 2.1.289 moves it when the mode row is full. A transcript that
 * quotes it sits above the prompt, so it never counts however near the bottom it is; and a screen
 * with no prompt line in its tail is not a Claude Code prompt at all, so it is no wall either.
 *
 * @param screen the surface text, or `undefined` when it could not be read
 * @returns true only when the banner line follows the last prompt line among the screen's last
 *   {@link SEAT_WALL_TAIL_LINES} non-blank lines
 */
export function screenShowsLoggedOut({ screen }: { screen: string | undefined }): boolean {
  if (screen === undefined) {
    return false;
  }
  const tail = screenTail({ screen });
  const prompt = tail.findLastIndex((line) => PROMPT_LINE.test(line));
  if (prompt === -1) {
    return false;
  }
  const footer = tail.slice(prompt + 1);
  // Claude Code draws no transcript below its live prompt, so a bullet or tool result there means this is not the
  // screen shape the banner was measured on — and a wrong wall closes a healthy seat.
  if (footer.some((line) => TRANSCRIPT_LINE.test(line))) {
    return false;
  }
  if (footer.some((line) => RIGHT_ALIGNED_LOGGED_OUT.test(line))) {
    return true;
  }
  const rule = tail[prompt - 1];
  const aboveRule = tail[prompt - 2];
  if (
    rule !== undefined &&
    RULE_LINE.test(rule) &&
    aboveRule !== undefined &&
    bannerRightAlignedAboveRule({ row: aboveRule, rule })
  ) {
    return true;
  }
  // A narrow pane hard-wraps the banner across as many rows as it needs, at column 0, so each
  // footer row is read together with every row beneath it — the footer is chrome only, checked just above — and
  // the banner still has to START a row.
  return footer.some((_, index) =>
    LOGGED_OUT_LINE.test(
      footer
        .slice(index)
        .map((row) => row.trim())
        .join(" "),
    ),
  );
}

/**
 * The retry spinner's line, when it stands in the screen's tail as the spinner itself rather than as quoted text:
 * the NEAREST column-0 line above the live prompt, where Claude Code draws it, in the spinner's own shape. A screen
 * with no prompt line in its tail is not a Claude Code prompt, so it shows no spinner either.
 *
 * @param screen the surface text
 * @returns the banner line exactly as drawn, or undefined
 */
function limitSpinnerLine({ screen }: { screen: string }): string | undefined {
  const tail = screenTail({ screen });
  const prompt = tail.findLastIndex((line) => PROMPT_LINE.test(line));
  const above = tail.slice(0, Math.max(prompt, 0));
  const start = above.findLastIndex((line) => !UNDER_SPINNER_LINE.test(line));
  if (start === -1) {
    return undefined;
  }
  const nearest = rejoinWrapped({ rows: above, start });
  if (!LIVE_SPINNER_LINE.test(nearest)) {
    return undefined;
  }
  return detectLimitRetryBanner({ text: nearest });
}

/**
 * The subscription refusal, when it is the nearest thing Claude Code drew above an empty composer still showing the
 * resend placeholder. MEASURED: a chair sat exactly so for hours, and `fleet resume` read it as a live, caught-up
 * chair because no wall matched.
 *
 * Unlike the other two walls this one is a TRANSCRIPT line, so `claude --resume` may redraw it from history after a
 * relaunch on a healthy plan. The placeholder is the second witness for that: it is the composer's own state, which a
 * relaunched process starts without. RESIDUE, stated: that a fresh process does not redraw the placeholder is
 * inferred from it being composer state, not measured on a resume; a reply that ends by quoting the refusal as a
 * bulleted line of its own, over the placeholder another error left, would read as this wall too, and costs one
 * in-place reseat that keeps the seat's context.
 *
 * Only the refusal's FIRST row is read, so a wrap after its opening words never matters; a pane under 48 columns,
 * which wraps those words themselves, reads as no wall — a false negative, never a closed healthy seat.
 *
 * @param screen the surface text
 * @returns true when the refusal stands over the placeholder
 */
function screenShowsSubscriptionRefused({ screen }: { screen: string }): boolean {
  const tail = screenTail({ screen });
  const prompt = tail.findLastIndex((line) => PROMPT_LINE.test(line));
  const promptLine = tail[prompt];
  if (promptLine === undefined || !RESEND_PLACEHOLDER_PROMPT.test(promptLine)) {
    return false;
  }
  // As for the login banner: transcript drawn below the live prompt is not the measured shape.
  if (tail.slice(prompt + 1).some((line) => TRANSCRIPT_ROW_EITHER_BULLET.test(line))) {
    return false;
  }
  const nearest = tail.slice(0, prompt).findLast((line) => !UNDER_SPINNER_LINE.test(line));
  return nearest !== undefined && SUBSCRIPTION_REFUSAL_START.test(nearest);
}

/**
 * The wall a screen shows, if any. Only the three concrete banners count — never quiet time, hook state or a
 * plan reading — because what this feeds closes a workspace. Logged out wins when more than one shows: the seat cannot
 * be recovered without its credential whatever limit line it also carries.
 *
 * @param screen the surface text, or `undefined` when it could not be read (which is no wall, not health)
 * @returns the wall, or `undefined` when no banner stands in the screen's tail
 */
export function detectSeatWall({ screen }: { screen: string | undefined }): SeatWall | undefined {
  if (screen === undefined) {
    return undefined;
  }
  if (screenShowsLoggedOut({ screen })) {
    return { kind: "logged-out" };
  }
  const banner = limitSpinnerLine({ screen });
  if (banner !== undefined) {
    return { banner, kind: "limit-retrying" };
  }
  if (screenShowsSubscriptionRefused({ screen })) {
    return { kind: "subscription-refused" };
  }
  return undefined;
}
