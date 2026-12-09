/**
 * The ask a failed firing's p0 finding is filed with — `handover register`'s `summary:` for the row
 * `./slotFailureHold.ts` files. PURE: split out so the hold's effectful shell stays one concern, and this stays a
 * function a test can feed a value.
 */
import { resolve } from "node:path";

import { fitOnOneLine, printableOneLine } from "#lib/oneLineSummary.js";
import { shellCommandLine } from "#lib/shellCommandLine.js";

import { summaryWrittenFit } from "../../../handover/summaryCap.js";

/** The most of a recipe id the compact ask prints, when the id is too long for the take to fit. */
const COMPACT_RECIPE_CHARS = 200;

/**
 * One failure finding's ask, which `handover register` writes as the row's `summary:`: the failure, the exact take
 * command — shell-quoted whole with `--home`, so the seat the card spawns runs it as written against this store
 * — and the failure's detail. Every value is printable on one line.
 *
 * The result ALWAYS fits the cap `handover start` enforces, since a row over it is one no seat can start.
 * Only the trailing detail is cut while the take fits whole. A recipe id is unbounded, though: one too long for the
 * take to fit is said in prose naming its row and home, the id cut — never a command with a placeholder for the id —
 * since the row and home still identify the failure exactly. Only if even that cannot fit is the line cut. Nothing
 * before the take is a value a definition chose, so the command opens at one fixed place. PURE.
 *
 * @param finding the finding's own slug, which the take names as its row
 * @param home the state home the hold wrote to, which the take must read
 * @param what the failure's kind, in parentheses after the attempt
 * @param detail what the firing recorded, cut first when the summary would not fit
 * @returns the ask
 */
export function failureFindingAsk({
  attempt,
  detail,
  finding,
  home,
  recipeId,
  slotIso,
  what,
}: {
  readonly attempt: number;
  readonly detail: string;
  readonly finding: string;
  readonly home: string;
  readonly recipeId: string;
  readonly slotIso: string;
  readonly what: string;
}): string {
  // Only a canonical instant, a number and a closed failure kind sit before the take, never the recipe id the command
  // names: a prose id could otherwise carry the words that open the command, or a shell separator.
  const failed =
    `A scheduled recipe failed its ${printableOneLine({ text: slotIso })} firing on attempt ${String(attempt)} ` +
    `(${printableOneLine({ text: what })}) and is held until this is fixed; `;
  // Absolute, so the take reads this store from any directory the seat runs in, and a relative home such as `--state`
  // can never print as a flag.
  const absoluteHome = resolve(home);
  const tail = printableOneLine({ text: detail });
  // The id never opens with `-`: the definition schema refuses one, since a verb would read it as a flag.
  const take = shellCommandLine({
    command: ["slopweaver", "automation", "repair", recipeId, "--row", finding, "--home", absoluteHome],
  });
  const full = longestFitting({ head: `${failed}take it with ${take}, which prints how to explain it — `, tail });
  if (full !== null) {
    return full;
  }
  // Prose, not a command, and never opened with the words that open one: a command the shell would run with a
  // placeholder for the id is worse than none.
  const compactHead =
    `${failed}run automation repair naming this recipe (its id is too long to print; it opens ` +
    `${fitOnOneLine({ maxChars: COMPACT_RECIPE_CHARS, text: printableOneLine({ text: recipeId }) })}), ` +
    `row ${printableOneLine({ text: finding })} and home ${printableOneLine({ text: absoluteHome })}, ` +
    "which prints how to explain it — ";
  const compact = longestFitting({ head: compactHead, tail });
  if (compact !== null) {
    return compact;
  }
  // An empty head always fits beside a lone `…`, so this cut is never null.
  return longestFitting({ head: "", tail: `${compactHead}${tail}` })!;
}

/**
 * `head` then as much of `tail` as the written summary can hold, cut with an ellipsis — or `null` when `head` and a
 * lone ellipsis already overflow. The written size only grows with the tail's length, so the longest cut is found by
 * bisection.
 *
 * @returns the longest fitting summary, or `null`
 */
function longestFitting({ head, tail }: { head: string; tail: string }): string | null {
  const whole = `${head}${tail}`;
  if (summaryWrittenFit({ summary: whole }).fits) {
    return whole;
  }
  let best = `${head}…`;
  if (!summaryWrittenFit({ summary: best }).fits) {
    return null;
  }
  let low = 1;
  let high = Array.from(tail).length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = `${head}${fitOnOneLine({ maxChars: mid, text: tail })}`;
    if (summaryWrittenFit({ summary: candidate }).fits) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}
