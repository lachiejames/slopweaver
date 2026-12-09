/**
 * `prs-backed-up`'s source: the `github landing --json` document a pass is handed, projected and evaluated.
 *
 * `github landing` is a multi-minute GitHub read and a DOORED provider — rule 3 says the verb owns that traffic, not
 * the monitor. So the monitor reads a document `github landing --json` already wrote, handed in with
 * `--landing <path>`, and reports `unmeasurable` NAMING THAT COMMAND when there is none.
 */
import { readFileSync } from "node:fs";

import { errorMessage } from "../lib/errorMessage.js";
import { isRecord } from "../lib/parsers.js";
import { safeJsonParse } from "../lib/safeJson.js";

import { evaluatePrsBackedUp, type LandingSubjectInput } from "./evaluate.js";
import type { MonitorReading } from "./types.js";

/** The one command a reader is told to run when the landing document is not there. */
const LANDING_RECIPE = "slopweaver github landing --json > <path> && slopweaver monitor check --landing <path>";

/**
 * Project a `github landing --json` document onto the fields `prs-backed-up` turns on.
 *
 * Every row is checked rather than trusted: this document is written by another verb and read here, so a
 * field it stops emitting must surface as `unmeasurable` rather than as a quiet zero.
 *
 * @param document the already-parsed document
 * @returns the projected rows, or the sentence saying why the shape was not understood
 */
export function projectLandingRows({
  document,
}: {
  document: unknown;
}): { readonly rows: readonly LandingSubjectInput[] } | { readonly because: string } {
  if (!isRecord(document)) {
    return { because: "the landing document is not a JSON object" };
  }
  const rows = document["rows"];
  if (!Array.isArray(rows)) {
    return { because: "the landing document has no `rows` array" };
  }
  const projected: LandingSubjectInput[] = [];
  for (const row of rows) {
    const one = projectLandingRow({ row });
    if ("because" in one) {
      return { because: one.because };
    }
    projected.push(one.row);
  }
  return { rows: projected };
}

/**
 * Project ONE landing row, or name the field whose absence stops the whole document being understood.
 *
 * One row's worth of checking sits here rather than in {@link projectLandingRows}'s loop so that the
 * document-level shape check and the row-level field checks are two readable things instead of one nest.
 *
 * @param row one element of the document's `rows` array, entirely unchecked
 * @returns the projected subject input, or the sentence saying what was missing
 */
function projectLandingRow({
  row,
}: {
  row: unknown;
}): { readonly row: LandingSubjectInput } | { readonly because: string } {
  if (!isRecord(row)) {
    return { because: "a landing row is not a JSON object" };
  }
  const repoSlug = row["repoSlug"];
  const number = row["number"];
  const title = row["title"];
  if (typeof repoSlug !== "string" || typeof number !== "number" || typeof title !== "string") {
    return { because: "a landing row is missing repoSlug, number or title" };
  }
  const action = row["action"];
  if (typeof action !== "string") {
    return { because: `landing row ${repoSlug}#${String(number)} has no \`action\`` };
  }
  const queue = row["queue"];
  if (!isRecord(queue) || typeof queue["kind"] !== "string") {
    return { because: `landing row ${repoSlug}#${String(number)} has no \`queue.kind\`` };
  }
  return {
    row: {
      action,
      blockedOn: blockedOnOf({ row }),
      ciRed: ciRedOn({ row }),
      number,
      queueKind: queue["kind"],
      repoSlug,
      title,
    },
  };
}

/**
 * Whether one row's CI is red at all — its `ci-green` test failed, or its `ciFailure` reads `red`.
 *
 * Both, because an advisory-only red PASSES `ci-green` (`../review/landingTests.ts`) so the
 * read can press it, while this monitor still keeps such a row off the owner's screen; reading the test alone would
 * have widened what pages the owner as a side effect of a change about pressing. A missing or malformed `tests` or
 * `ciFailure` answers false — a document from before either field carries none that matter here, and a
 * refusal would blank the whole monitor over an optional fact.
 *
 * @param row the already-checked row record
 * @returns true when a `ci-green` test failed or the row's `ciFailure.kind` is `red`
 */
function ciRedOn({ row }: { row: Readonly<Record<string, unknown>> }): boolean {
  const ciFailure = row["ciFailure"];
  if (isRecord(ciFailure) && ciFailure["kind"] === "red") {
    return true;
  }
  const tests = row["tests"];
  if (!Array.isArray(tests)) {
    return false;
  }
  return tests.some((test) => isRecord(test) && test["id"] === "ci-green" && test["verdict"] === "fail");
}

/**
 * The code owners one row names.
 *
 * A missing or non-array `blockedOn` is EMPTY rather than a refusal, because `github landing` omits the
 * field on a row that is not blocked at all — which is the common case and says nothing about the shape.
 *
 * @param row the already-checked row record
 * @returns every string in its `blockedOn`, in order
 */
function blockedOnOf({ row }: { row: Readonly<Record<string, unknown>> }): readonly string[] {
  const blockedOn = row["blockedOn"];
  if (!Array.isArray(blockedOn)) {
    return [];
  }
  return blockedOn.filter((owner): owner is string => typeof owner === "string");
}

/**
 * Read and evaluate `prs-backed-up` off the handed-in landing document.
 *
 * @param landingPath the `github landing --json` document, or `undefined` when none was handed in
 * @returns the reading, `unmeasurable` naming the command to run when the document is missing or unreadable
 */
export function readPrsBackedUp({ landingPath }: { landingPath: string | undefined }): MonitorReading {
  if (landingPath === undefined) {
    return {
      because: `no landing document was handed in — run \`${LANDING_RECIPE}\``,
      monitorId: "prs-backed-up",
      state: "unmeasurable",
    };
  }
  let text: string;
  try {
    text = readFileSync(landingPath, "utf8");
  } catch (cause) {
    return {
      because: `the landing document at ${landingPath} could not be read: ${errorMessage({ error: cause })}`,
      monitorId: "prs-backed-up",
      state: "unmeasurable",
    };
  }
  let document: unknown;
  try {
    document = safeJsonParse({ label: "a github landing document", text });
  } catch (cause) {
    return {
      because: `the landing document at ${landingPath} is not JSON: ${errorMessage({ error: cause })}`,
      monitorId: "prs-backed-up",
      state: "unmeasurable",
    };
  }
  const projected = projectLandingRows({ document });
  if ("because" in projected) {
    return { because: projected.because, monitorId: "prs-backed-up", state: "unmeasurable" };
  }
  if (projected.rows.length === 0) {
    // An EMPTY document is not evidence that anything cleared, and reading it as `clear` is the one way this
    // lane can take a real card off the owner's screen. The document is handed in, and `github landing` narrows on
    // --repo, --author, --limit and --include-drafts without changing its shape, so a pass handed a tighter
    // capture than the pass that posted would settle every open `mon-prs-` step while the pull requests are
    // still blocked. The failure direction is chosen deliberately: a card that lingers one pass too long is
    // recoverable with `hand done`, and one that vanishes is not. See `unit/monitor/pass.test.ts`.
    return {
      because: `the landing document at ${landingPath} carries no rows, which is not evidence that anything cleared — re-run \`${LANDING_RECIPE}\``,
      monitorId: "prs-backed-up",
      state: "unmeasurable",
    };
  }
  return evaluatePrsBackedUp({ rows: projected.rows });
}
