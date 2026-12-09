/**
 * The one place a verb records the owner's kind-answer presses (`../../../monitor/kindAnswerPresses.ts`) and says what each
 * came to — `monitor check --fire`, `hand push`, `hand wake`, `hand show` and `hand mute` all run it after their
 * reconcile, so a press is honoured before any of them asks whether to raise a note, and each exits 1 once it has met a
 * problem here: a press it could not honour may still keep a note down.
 */
import type { HandStep } from "../../../hand/step.js";
import { type KindPressOutcome, recordKindAnswerPresses } from "../../../monitor/kindAnswerPresses.js";
import type { KindAnswerPorts } from "../../../monitor/statePorts.js";

/**
 * One press's line.
 *
 * @param outcome what the press came to
 * @returns the line, or undefined for a refusal, which its problem line already names
 */
function pressLine({ outcome }: { outcome: KindPressOutcome }): string | undefined {
  switch (outcome.kind) {
    case "muted":
      return `muted ${outcome.monitorId}'s note (pressed on ${outcome.stepId}) — its cards still post; \`slopweaver hand mute remove ${outcome.monitorId}\` reverses it`;
    case "held":
      return `${outcome.stepId}'s note stays down until ${outcome.base} reads worse`;
    case "moot":
      return `"When it gets worse" on ${outcome.stepId} came to nothing: ${outcome.why}`;
    case "refused":
      return undefined;
  }
}

/**
 * Record every waiting kind-answer press and write one line per press and per problem.
 *
 * @param home the state home
 * @param kindAnswers the registers each press is recorded into
 * @param open every step the register carries open, read after the reconcile
 * @param verb the verb's name, which opens each line
 * @param writeDiagnostic where the lines go — stderr, beside the reconcile's own report
 * @returns how many problems were met, so a caller can choose its exit
 */
export async function recordAndReportKindPresses({
  home,
  kindAnswers,
  open,
  verb,
  writeDiagnostic,
}: {
  home: string;
  kindAnswers: KindAnswerPorts;
  open: readonly HandStep[];
  verb: string;
  writeDiagnostic: (line: string) => void;
}): Promise<number> {
  const report = await recordKindAnswerPresses({ home, kindAnswers, open });
  for (const outcome of report.outcomes) {
    const line = pressLine({ outcome });
    if (line !== undefined) {
      writeDiagnostic(`${verb}: ${line}`);
    }
  }
  for (const problem of report.problems) {
    writeDiagnostic(`${verb}: ${problem.message}`);
  }
  return report.problems.length;
}

/**
 * Record the owner's presses as {@link recordAndReportKindPresses} does, then read both kind-answer registers and name
 * every failure met there. A register that will not answer, or an entry that will not read, may hold a note down that
 * this verb would otherwise go on as if absent — so each one counts against the verb's exit. `hand mute` lists the
 * registers itself and calls {@link recordAndReportKindPresses} alone.
 *
 * @param home the state home
 * @param kindAnswers the registers the presses go into and are then read from
 * @param open every step the register carries open, read after the reconcile
 * @param verb the verb's name, which opens each line
 * @param writeDiagnostic where the lines go
 * @returns how many problems were met, presses and registers together
 */
export async function recordKindPressesAndCheckStores({
  home,
  kindAnswers,
  open,
  verb,
  writeDiagnostic,
}: {
  home: string;
  kindAnswers: KindAnswerPorts;
  open: readonly HandStep[];
  verb: string;
  writeDiagnostic: (line: string) => void;
}): Promise<number> {
  const pressProblems = await recordAndReportKindPresses({ home, kindAnswers, open, verb, writeDiagnostic });
  const storeProblems = await kindAnswerStoreProblems({ home, kindAnswers });
  for (const message of storeProblems) {
    writeDiagnostic(`${verb}: ${message}`);
  }
  return pressProblems + storeProblems.length;
}

/**
 * Every failure reading the two kind-answer registers meets: a register that would not answer, or an entry that would
 * not read — each a message naming it.
 *
 * @param home the state home
 * @param kindAnswers the two registers
 * @returns one message per failure, empty when both read whole
 */
export async function kindAnswerStoreProblems({
  home,
  kindAnswers,
}: {
  home: string;
  kindAnswers: KindAnswerPorts;
}): Promise<readonly string[]> {
  const mutes = await kindAnswers.noteMutes.read({ home });
  const holds = await kindAnswers.escalationHolds.read({ home });
  const muteMessages = mutes.isErr() ? [mutes.error.message] : mutes.value.problems.map((problem) => problem.message);
  const holdMessages = holds.isErr() ? [holds.error.message] : holds.value.problems.map((problem) => problem.message);
  return [...muteMessages, ...holdMessages];
}
