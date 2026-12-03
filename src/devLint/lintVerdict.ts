/**
 * What a `dev lint` run SAYS once its gates have settled: each gate's summary line, the composed exit code, and
 * the closing lines that state how much of the bar the run actually was. Pure, and split from `./devLint.ts`,
 * which plans and spawns, along that seam: everything here reads finished results and returns text or a code.
 */
import { EXIT_DEFERRED, EXIT_ERROR, EXIT_OK } from "../cli/exitCodes.js";
import type { LintCheckResult, LintLane, LintRun } from "./devLint.js";
import { concurrencyLine, secondsLabel } from "./gateRunner.js";

/**
 * A lap's whole closing block, in print order, and its exit code. Pure.
 *
 * The order is the contract: the `dev lint:` heading, one summary line per gate in plan order, the concurrency
 * witness, the `--only` scope line on a narrowed run, each failed gate's recap ({@link failedGateRecapLines}),
 * the narrowed re-check commands ({@link failedRecheckLines}) when a gate that ran failed, and the verdict line
 * LAST. The recap and the re-check sit directly above the verdict so a read of the log's tail carries each
 * failed gate's finding and the command that re-checks it, not only its name.
 *
 * On a narrowed run the verdict counts the gates this run reported, against the whole plan, never the lane's
 * own scope: the last line is the one a caller reads, and a `--only` run of one gate once closed on "the seat
 * lane ran 89 of 92 gates" directly under the scope line saying it ran 1.
 *
 * @param concurrency the pool width this machine ran, which the witness ratio is read against
 * @param results every gate's outcome, in plan order
 * @param run the resolved plan: its lane, scope, `--only` flag and the gates it spawned
 * @param totalGates how many gates the whole plan holds, for the `--only` scope line
 * @param wallMs how long the whole lap took
 * @returns the closing lines, each without a trailing newline, and the process exit code
 */
export function lapClose({
  concurrency,
  results,
  run,
  totalGates,
  wallMs,
}: {
  concurrency: number;
  results: readonly LintCheckResult[];
  run: LintRun;
  totalGates: number;
  wallMs: number;
}): { readonly lines: readonly string[]; readonly exit: number } {
  const { lane, laneScope, partial, running, uncovered } = run;
  const { exit } = composeLint({ planned: running.map((check) => check.name), results });
  const lines = ["dev lint:", ...results.map((result) => lintSummaryLine({ result }))];
  lines.push(concurrencyLine({ concurrency, results, wallMs }));
  if (partial) {
    lines.push(onlyScopeLine({ ran: results.map((result) => result.name), total: totalGates }));
  }
  lines.push(...failedGateRecapLines({ results }));
  lines.push(...failedRecheckLines({ lane, results }));
  const withheld = results.filter((result) => result.withheld !== undefined).map((result) => result.name);
  const scope = partial ? { ran: results.length, total: totalGates } : laneScope;
  lines.push(laneVerdictLine({ lane, ok: exit !== EXIT_ERROR, partial, scope, uncovered, withheld }));
  return { exit, lines };
}

/**
 * One gate's line in the closing summary: its verdict, how long it took, and whether it was killed or withheld.
 *
 * The timing is not decoration — it is what makes `GATE_TIMEOUT_MS` (`./gateRunner.ts`) re-measurable from an
 * ordinary lap instead of from a bespoke instrumentation run.
 *
 * @param result the gate's outcome
 * @returns the summary line, without its trailing newline
 * @internal — {@link lapClose} and this module's test.
 */
export function lintSummaryLine({ result }: { result: LintCheckResult }): string {
  if (result.withheld !== undefined) {
    return `  – ${result.name} — NOT RUN, withheld: ${result.withheld}`;
  }
  const time = result.elapsedMs === undefined ? "" : ` (${secondsLabel({ ms: result.elapsedMs })})`;
  const hung = result.hung === true ? " — HUNG, killed at the ceiling" : "";
  return `  ${result.ok ? "✓" : "✗"} ${result.name}${time}${hung}`;
}

/**
 * How many of one failed gate's own lines the closing recap repeats before pointing back at its section.
 *
 * Bounded because the recap sits in the TAIL of the log, where a default `github run-log` read lands: a
 * gate that failed on a thousand findings would otherwise push every other failed gate, and the verdict
 * line, out of that window. Twenty holds a typical finding list plus the four-line refusal that closes it.
 *
 * @internal — {@link failedGateRecapLines} and its test.
 */
export const RECAP_LINES_PER_GATE = 20;

/**
 * The closing recap: every gate that RAN and failed, each followed by what it printed, so the end of the log
 * carries the finding and not only the gate's name. Pure.
 *
 * The `✗ <name>` summary line says WHICH gate failed and nothing about why, and on the hosted runner the why
 * sits hundreds of lines up, inside a lap thousands of lines long. A read of the log's tail — the default one,
 * and the one a session reaches for first — then names the failure without showing it. So each failed gate's
 * output is repeated here, blank lines dropped, up to {@link RECAP_LINES_PER_GATE} lines; past that, the line
 * names how many more there are and the section header that holds them all. A withheld gate is not repeated:
 * it ran nothing, and its summary line already carries its reason.
 *
 * @param results every gate's outcome, in plan order
 * @returns the recap lines, each without a trailing newline; empty when no gate that ran failed
 * @internal — {@link lapClose} and its test.
 */
export function failedGateRecapLines({ results }: { results: readonly LintCheckResult[] }): readonly string[] {
  const lines: string[] = [];
  for (const result of results) {
    if (result.ok || result.withheld !== undefined) {
      continue;
    }
    const printed = result.output === undefined ? [] : result.output.split("\n").filter((line) => line.trim() !== "");
    lines.push(`dev lint: ${result.name} FAILED — what it printed, repeated from its section:`);
    if (printed.length === 0) {
      lines.push("  (nothing: its exit code alone failed it)");
    }
    for (const line of printed.slice(0, RECAP_LINES_PER_GATE)) {
      lines.push(`  ${line}`);
    }
    if (printed.length > RECAP_LINES_PER_GATE) {
      const more = printed.length - RECAP_LINES_PER_GATE;
      lines.push(`  … ${String(more)} more line(s) under \`dev lint: ${result.name}\` above`);
    }
  }
  return lines;
}

/**
 * The commands that re-check only the gates that RAN and failed, in plan order, on the lane that ran them — a
 * heading, then one command per line — or nothing when none did. Pure.
 *
 * A whole re-run after fixing one gate re-pays every gate that already passed. MEASURED: one no-diff seat lane
 * on a 10-CPU Mac cost 855 CPU-seconds (696 user, 159 system) in 173s of wall time, while a single gate costs
 * its own printed seconds, a few for most. Reproduce with `time slopweaver dev lint --lane seat`. With
 * several seats re-running the whole lane after each fix, the machine held on CPU and stopped every new seat;
 * `--only` already narrowed a run, and a failing run never said so. A withheld gate is left out, because it
 * ran nothing and its own summary line already names its re-run.
 *
 * On the `seat` lane a fetch comes first: the fix may take longer than the lane's fifteen-minute fetch bound
 * (`SEAT_FETCH_MAX_AGE_MS`, `./seatLint.ts`), and a re-check refused as stale would spawn nothing. The fetch
 * cannot change what the re-check judges against, since the merge-base of an unmoved HEAD and a newer
 * origin/main is the same commit. It is its OWN line, never chained with `&&`: the raw-Bash gate passes a
 * two-command chain only within `CHAIN_MAX_CHARS` (`../admit/rawBash.ts`), and a long failure list would push
 * the pasted chain past it.
 *
 * @param lane the lane the failures ran on, so the narrowed run judges them the same way
 * @param results every gate's outcome, in plan order
 * @returns the heading and each command, without trailing newlines; empty when no gate that ran failed
 * @internal — {@link lapClose} and its test.
 */
export function failedRecheckLines({
  lane,
  results,
}: {
  lane: LintLane;
  results: readonly LintCheckResult[];
}): readonly string[] {
  const failed = results.filter((result) => !result.ok && result.withheld === undefined).map((r) => r.name);
  if (failed.length === 0) {
    return [];
  }
  const commands = lane === "seat" ? ["git fetch origin main"] : [];
  commands.push(`slopweaver dev lint --lane ${lane} --only ${failed.join(",")}`);
  return ["dev lint: once fixed, re-check only what failed, one command per line:", ...commands.map((c) => `  ${c}`)];
}

/**
 * Compose the final verdict: `ok` iff every PLANNED check reported and passed. Pure.
 *
 * Fail closed: `every` is true of an empty list, so a lap that ran nothing — or lost a
 * gate's outcome between spawn and summary — would otherwise read PASS. Each planned gate must report
 * EXACTLY once by name: a count alone lets a duplicated green outcome stand in for a missing one.
 *
 * A WITHHELD gate is never a pass: when every gate that ran passed and the only gap is a withheld one, the
 * exit is `EXIT_DEFERRED` — not yet, run it again unchanged — rather than a 0 a caller would read as green
 * or a 1 it would go hunting a finding for.
 *
 * @param results the per-check outcomes
 * @param planned the name of every check this lap set out to run
 * @returns the overall pass/fail + the process exit code (0 all-clear, 4 all that ran passed but a gate was
 *   withheld, 1 any failure)
 * @internal — {@link lapClose} and this module's test.
 */
export function composeLint({
  results,
  planned,
}: {
  results: readonly LintCheckResult[];
  planned: readonly string[];
}): {
  readonly ok: boolean;
  readonly exit: number;
} {
  const complete =
    planned.length > 0 &&
    results.length === planned.length &&
    planned.every((name) => results.filter((r) => r.name === name).length === 1);
  const ranClean = results.every((r) => r.ok || r.withheld !== undefined);
  const withheld = results.some((r) => r.withheld !== undefined);
  if (complete && ranClean && !withheld) {
    return { exit: EXIT_OK, ok: true };
  }
  if (complete && ranClean) {
    return { exit: EXIT_DEFERRED, ok: false };
  }
  return { exit: EXIT_ERROR, ok: false };
}

/**
 * The line an `--only` run prints above its verdict, naming how much of the bar it actually was.
 *
 * Same reason {@link laneVerdictLine} names what a lane skipped: a bare `PASS` from a run that spawned one
 * gate out of forty reads as the whole bar, and this flag exists precisely so sessions run narrow laps. The
 * count is DERIVED from the plan rather than written here, so registering a gate updates this line by itself.
 *
 * @param ran the gates this run actually spawned, in plan order
 * @param total how many gates the whole plan holds
 * @returns the scope line, without its trailing newline
 * @internal — {@link lapClose} and this module's test.
 */
export function onlyScopeLine({ ran, total }: { ran: readonly string[]; total: number }): string {
  return `dev lint: --only ran ${String(ran.length)} of ${String(total)} gates, NOT the whole bar: ${ran.join(", ")}`;
}

/**
 * The last line of a run: the verdict, and — on the `local` lane — what that verdict does NOT cover.
 *
 * A bare `PASS` from a lane that skipped a check reads as the whole bar, and the whole point of the split is
 * that a green pre-push no longer means what it used to. So the lane says so in the line a caller actually
 * looks at, rather than only in a doc.
 *
 * **A COUNT, not the names**, since the local lane is an opt-in: it excludes 62 of 67 gates,
 * and a line that listed all of them would be a paragraph printed exactly where a caller wants one sentence
 * — so the sentence that used to raise the alarm would be the one nobody reads. Both numbers are derived
 * from the plan, so registering a gate or flagging one `offRepoState` updates this by itself, and it names
 * what to do about the gap rather than only that there is one.
 *
 * **The `seat` lane NAMES what it left out**, PASS or FAIL: its gap is a handful of whole-project gates plus
 * what this change left owed (whole-tree Prettier after a formatter input moved, a skipped type check) and the
 * root typecheck's untouched-caller residue, each one a thing a seat might wrongly assume it just checked, so
 * the names are the sentence.
 *
 * **A withheld gate turns a PASS into `INCOMPLETE`** and is named in the same line: every gate that ran passed,
 * and that is all the line may claim.
 *
 * **A narrowed run counts what IT ran** ({@link narrowedVerdictLine}), so the scope is the run's and not the
 * lane's; every whole-lane line below is unchanged by that branch.
 *
 * @param ok whether every check in the lane that ran passed
 * @param scope how much of the whole plan this verdict may claim: the lane's on a whole-lane run, the gates
 *   the run reported on a narrowed one
 * @param partial whether `--only` narrowed the run, so `scope` counts the run rather than the lane
 * @param lane which lane ran, deciding whether its gap is counted or named
 * @param uncovered what a `seat` run did not cover, by name
 * @param withheld the gates this run planned and then refused to spawn, by name
 * @returns the verdict line, without its trailing newline
 * @internal — {@link lapClose} and this module's test.
 */
export function laneVerdictLine({
  ok,
  partial,
  scope,
  lane,
  uncovered,
  withheld,
}: {
  ok: boolean;
  partial: boolean;
  scope: { readonly ran: number; readonly total: number };
  lane: LintLane;
  uncovered: readonly string[];
  withheld: readonly string[];
}): string {
  let verdict = ok ? "PASS" : "FAIL";
  if (ok && withheld.length > 0) {
    verdict = `INCOMPLETE (${withheld.join(", ")} NOT run: withheld, the reason is above)`;
  }
  if (partial) {
    return narrowedVerdictLine({ lane, scope, uncovered, verdict });
  }
  const { ran, total } = scope;
  if (lane === "seat") {
    return (
      `dev lint: ${verdict} — the seat lane ran ${String(ran)} of ${String(total)} gates and did NOT cover: ` +
      `${uncovered.join(", ")}. CI, or \`slopweaver github lap\` where hosted Actions are off, runs them.`
    );
  }
  if (ran === total) {
    return `dev lint: ${verdict}`;
  }
  return (
    `dev lint: ${verdict} — this lane ran ${String(ran)} of ${String(total)} gates. ` +
    `The other ${String(total - ran)} are CI's: watch \`build\` with \`slopweaver github checks --wait\`, ` +
    `and read a red leg with \`--log\`.`
  );
}

/**
 * The verdict line of an `--only` run, counting the gates that run reported rather than its lane's.
 *
 * Each lane keeps its own pointer, worded so it stays true of a selection: the local lane's "the other N are
 * CI's" would be false here, since some of the gates this run skipped are local ones it was simply not asked
 * for; and the seat lane's `uncovered` names the lane's structural gap, not what `--only` left out, so the
 * line attributes it to the lane.
 *
 * @param verdict the already-decided PASS, FAIL or INCOMPLETE word
 * @param scope the gates this run reported, against the whole plan
 * @param uncovered what the `seat` lane never covers, by name
 * @returns the narrowed verdict line, without its trailing newline
 */
function narrowedVerdictLine({
  lane,
  scope,
  uncovered,
  verdict,
}: {
  lane: LintLane;
  scope: { readonly ran: number; readonly total: number };
  uncovered: readonly string[];
  verdict: string;
}): string {
  const count = `${String(scope.ran)} of ${String(scope.total)} gates`;
  if (lane === "seat") {
    return (
      `dev lint: ${verdict} — this narrowed seat run ran ${count}. The seat lane did NOT cover: ` +
      `${uncovered.join(", ")}. CI, or \`slopweaver github lap\` where hosted Actions are off, runs them.`
    );
  }
  if (lane === "local") {
    return (
      `dev lint: ${verdict} — this narrowed local run ran ${count}. Gates outside the local lane are CI's: ` +
      `watch \`build\` with \`slopweaver github checks --wait\`, and read a red leg with \`--log\`.`
    );
  }
  return `dev lint: ${verdict} — this narrowed run ran ${count}.`;
}
