/**
 * `slopweaver machine capacity` — read the top memory footprints, swap, load, the VM compressor's segment
 * usage and the swapfile count off the real machine, classify each process as this checkout's own fleet or
 * foreign, and print a one-line verdict NAMING the subject it graded. When a foreign process or swap crosses
 * its threshold, publish a `capacity-alert` onto the supervisor stream; when the compressor, the swapfile
 * count or the 1-minute load crosses its HOLD threshold, publish a `capacity-hold` (a hold on boots in flight
 * alone holds a spawn and publishes nothing — `streamEvents`) — the §7 sweep contract
 * runs this every tick, so a briefing that never opens a screen still sees the mds case this verb was built
 * for, and the fill step reads `hold` before it spawns (the panic and the load reading,
 * `../../../live/machine/capacity.ts`'s threshold headers).
 *
 * `--wait` waits for a HOLD to clear on the one wait contract (`../../../live/machine/capacityWait.ts`).
 *
 * Effectful shell only; the parsing, classification and verdict are `../../../live/machine/capacity.ts`.
 */
import { buildCeilingsReading, type CeilingsReading, type PlanCeilingInputs } from "../../../capacity/ceilings.js";
import { ceilingLines } from "../../../capacity/ceilingsRender.js";
import { readPlanCeilings } from "../../../capacity/readCeilings.js";
import { slopweaverHome } from "../../../config.js";
import { type SupervisorEventPort, supervisorEventPort } from "../../../events/store.js";
import { type Logger, logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { DEFAULT_TOP_N, type MachineCapacityReport } from "../../../live/machine/capacity.js";
import { renderBriefMachineCapacityLines } from "../../../live/machine/capacityBrief.js";
import { renderMachineCapacityLines } from "../../../live/machine/capacityRender.js";
import { readMachineCapacity } from "../../../live/machine/capacityWait.js";
import { type DiskLimitPort, diskLimitPort, diskLimitSettingRead } from "../../../live/machine/diskLimitsStore.js";
import type { MachineDispatchStoreError } from "../../../live/machine/dispatchErrors.js";
import { type MachineDispatchPort, machineDispatchPort } from "../../../live/machine/dispatchStore.js";
import { type MachineCapacityDepsFor, productionMachineCapacityDeps } from "../../../live/machine/read.js";
import { type SpawnBackoffReport, spawnBackoffLine, spawnBackoffStatus } from "../../../live/machine/spawnBackoff.js";
import { readSpawnBackoffState } from "../../../live/machine/spawnBackoffStore.js";
import type { PrintedReadingAppend } from "../../../readings/printedReading.js";
import { recordReading as recordReadingInStore } from "../../../readings/store.js";
import { parseWaitOptions, WAIT_FLAG_SPEC, type WaitOptions } from "../../../wait/flags.js";
import { realWaitClock, type WaitClock } from "../../../wait/loop.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_DEFERRED, EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { booleanFlagsOf, type FlagSpec, type ParsedFlags, parseFlags, stringFlagsOf } from "../../parseFlags.js";
import { publishCapacityEvents, waitPublishingCapacityEvents } from "./capacityEvents.js";
import {
  capacityJsonOf,
  exitAfterRecording,
  RECORD_READING_NEEDS_JSON,
  type RecordCapacityReading,
} from "./capacityReading.js";
import { MACHINE_CAPACITY_USAGE } from "./capacityUsage.js";

const FLAGS: FlagSpec = {
  boolean: ["brief", "full", "json", ...WAIT_FLAG_SPEC.boolean],
  string: ["home", "record-reading", "top", ...WAIT_FLAG_SPEC.string],
};

/** `--`-prefixed, for the help-truth ratchet. */
export const MACHINE_CAPACITY_FLAG_NAMES: readonly string[] = [
  ...stringFlagsOf({ spec: FLAGS }),
  ...booleanFlagsOf({ spec: FLAGS }),
]
  .map((name) => `--${name}`)
  .toSorted();

/**
 * Parse `machine capacity`'s flags. Exported so the help-truth ratchet probes the REAL parser.
 *
 * @param rest the argv tail after the verb
 * @returns the parsed flags, or the parse errors
 */
export function parseMachineCapacityArgs({ rest }: { rest: readonly string[] }): ReturnType<typeof parseFlags> {
  return parseFlags({ args: rest, spec: FLAGS });
}

/** `--home`/`--top`, resolved to their real defaults. */
function resolvedOptions({ values }: { values: ParsedFlags["values"] }): { home: string; topN: number } {
  const home = typeof values["home"] === "string" ? values["home"] : slopweaverHome();
  const topRaw = typeof values["top"] === "string" ? Number(values["top"]) : DEFAULT_TOP_N;
  return { home, topN: Number.isSafeInteger(topRaw) && topRaw > 0 ? topRaw : DEFAULT_TOP_N };
}

/**
 * Print the report, in the shape `--json` asked for.
 *
 * `--json` carries the DISPATCH REGISTER's standing beside the reading, read here in the shell. That is what
 * lets the supervisor gate judge a hold off the tick's EXISTING capacity capture instead of a thirteenth
 * source — see `../../../live/machine/dispatchBlock.ts`. Under `--record-reading` it answers the append the
 * caller makes once the run's exit is known (`./capacityReading.ts`); nothing is appended here. A register the
 * store will not read prints NO document and is the refusal the caller exits on.
 */
async function printReport({
  report,
  ceilings,
  json,
  brief,
  full,
  log,
  dispatches,
  home,
  nowIso,
  recordBy,
}: {
  report: MachineCapacityReport;
  ceilings: CeilingsReading;
  json: boolean;
  brief: boolean;
  full: boolean;
  log: Pick<Logger, "error" | "out">;
  dispatches: MachineDispatchPort;
  home: string;
  nowIso: string;
  recordBy: string | undefined;
}): Promise<Result<PrintedReadingAppend | undefined, MachineDispatchStoreError>> {
  const spawnBackoff = spawnBackoffReportFor({ home, nowIso });
  if (json) {
    const output = await capacityJsonOf({
      brief,
      by: recordBy,
      ceilings,
      dispatches,
      home,
      nowIso,
      report,
      spawnBackoff,
    });
    if (output.isErr()) {
      return err(output.error);
    }
    log.out({ line: output.value.text });
    return ok(output.value.append);
  }
  if (brief) {
    for (const line of renderBriefMachineCapacityLines({ ceilings, report, spawnBackoff })) {
      log.out({ line });
    }
    return ok(undefined);
  }
  // The ceilings first, so the machine's own verdict stays the last line a reader and a test both look at; the
  // spawn backoff between them, printed only while it is closing the door.
  const backoffLine = spawnBackoffLine({ report: spawnBackoff });
  const lines = [
    ...ceilingLines({ reading: ceilings }),
    ...(backoffLine === undefined ? [] : [backoffLine]),
    ...renderMachineCapacityLines({ full, report }),
  ];
  for (const line of lines) {
    log.out({ line });
  }
  return ok(undefined);
}

/**
 * Append what the print carried and say what the run exits with — or, when the print was refused because the dispatch
 * register would not read, say so and exit on it: no document was printed, so there is nothing to record.
 */
function exitAfterPrinting({
  printed,
  exit,
  log,
  recordReading,
}: {
  printed: Result<PrintedReadingAppend | undefined, MachineDispatchStoreError>;
  exit: number;
  log: Pick<Logger, "error">;
  recordReading: RecordCapacityReading;
}): number {
  if (printed.isErr()) {
    log.error({ msg: `machine capacity: no --json document — ${printed.error.message}` });
    return EXIT_ERROR;
  }
  return exitAfterRecording({ append: printed.value, exit, log, recordReading });
}

/** The fleet spawn backoff's phase at the reading, read off its state file — or why that file is unreadable. */
function spawnBackoffReportFor({ home, nowIso }: { home: string; nowIso: string }): SpawnBackoffReport {
  const state = readSpawnBackoffState({ home });
  if (state.isErr()) {
    return { message: state.error.message, phase: "unreadable" };
  }
  return spawnBackoffStatus({ nowIso, state: state.value });
}

/** Grade every plan's reading beside this machine report — the ONE ceilings reading. */
function ceilingsFor({
  report,
  plans,
  nowIso,
}: {
  report: MachineCapacityReport;
  plans: PlanCeilingInputs;
  nowIso: string;
}): CeilingsReading {
  let load1: number | null = null;
  if (report.load !== undefined) {
    load1 = report.load.load1;
  }
  let idlePct: number | null = null;
  if (report.hiddenCpu.idlePct !== undefined) {
    idlePct = report.hiddenCpu.idlePct;
  }
  return buildCeilingsReading({
    machine: { hold: report.hold, holdSubjects: report.holdSubjects, idlePct, load1, loadHold: report.loadHold },
    observedAtIso: nowIso,
    plans,
  });
}

/** How the shell reads every plan once — `readPlanCeilings`, or a test's fixed inputs. */
type PlanReader = (args: { home: string; nowIso: string }) => Promise<PlanCeilingInputs>;

/** A finding (alert or hold) exits 1 — this verb is `diagnostic` — and a clean reading exits 0. */
function findingExit({ report }: { report: MachineCapacityReport }): number {
  return report.alert || report.hold ? EXIT_ERROR : EXIT_OK;
}

/** One `--wait` status line: under --json stdout carries ONE document, so it goes to the diagnostic channel. */
function writeWaitStatus({
  json,
  line,
  log,
}: {
  json: boolean;
  line: string;
  log: Pick<Logger, "error" | "out">;
}): void {
  if (json) {
    log.error({ msg: line });
    return;
  }
  log.out({ line });
}

/** The flags one run resolved, shared by the single read and the `--wait` path. */
interface CapacityRunOptions {
  brief: boolean;
  full: boolean;
  json: boolean;
  home: string;
  topN: number;
  recordBy: string | undefined;
  wait: WaitOptions;
}

/**
 * The run's flags resolved, or the exit a bad one ends on once its lines are said: a parse error with the usage,
 * and `--record-reading` without `--json` before any read, since only a `--json` document can be filed.
 */
function capacityRunOptions({
  rest,
  log,
}: {
  rest: readonly string[];
  log: Pick<Logger, "error">;
}): Result<CapacityRunOptions, number> {
  const parsed = parseMachineCapacityArgs({ rest }).andThen((flags) =>
    parseWaitOptions({ values: flags.values }).map((wait) => ({ values: flags.values, wait })),
  );
  if (parsed.isErr()) {
    [...parsed.error, MACHINE_CAPACITY_USAGE].forEach((error) => {
      log.error({ msg: error });
    });
    return err(EXIT_USAGE);
  }
  const { values, wait } = parsed.value;
  const json = values["json"] === true;
  const recordBy = typeof values["record-reading"] === "string" ? values["record-reading"] : undefined;
  if (recordBy !== undefined && !json) {
    log.error({ msg: RECORD_READING_NEEDS_JSON });
    return err(EXIT_USAGE);
  }
  const { home, topN } = resolvedOptions({ values });
  return ok({ brief: values["brief"] === true, full: values["full"] === true, home, json, recordBy, topN, wait });
}

/**
 * The `--wait` path: the poll publishes as `./capacityEvents.ts` says, and under `--record-reading` only the
 * reading the wait ended on is recorded, once.
 */
async function runCapacityWait({
  options,
  ports,
  read,
  readPlans,
  log,
  nowIso,
  clock,
  recordReading,
}: {
  options: CapacityRunOptions;
  ports: MachineCapacityPorts;
  read: () => MachineCapacityReport;
  readPlans: PlanReader;
  log: Pick<Logger, "error" | "out">;
  nowIso: () => string;
  clock: WaitClock;
  recordReading: RecordCapacityReading;
}): Promise<number> {
  const { brief, full, home, json, recordBy, wait } = options;
  const outcome = await waitPublishingCapacityEvents({
    clock,
    emit: (line) => {
      writeWaitStatus({ json, line, log });
    },
    events: ports.events,
    home,
    log,
    nowIso,
    read,
    timeoutSeconds: wait.timeoutSeconds,
  });
  // The plans are read ONCE, after the machine sample the wait ended on, never inside the poll: a plan read is
  // the slow half, and a ceiling taken at the start of a long wait would print stale beside a fresh machine.
  const finalIso = nowIso();
  const report = outcome.reading;
  const plans = await readPlans({ home, nowIso: finalIso });
  const ceilings = ceilingsFor({ nowIso: finalIso, plans, report });
  const printed = await printReport({
    brief,
    ceilings,
    dispatches: ports.dispatches,
    full,
    home,
    json,
    log,
    nowIso: finalIso,
    recordBy,
    report,
  });
  let exit = findingExit({ report });
  if (outcome.kind === "timed-out") {
    const line = `WAIT-TIMEOUT machine capacity HOLD on ${report.holdSubjects.join(" and ")} still on after ${String(wait.timeoutSeconds)}s`;
    writeWaitStatus({ json, line, log });
    exit = EXIT_DEFERRED;
  }
  return exitAfterPrinting({ exit, log, printed, recordReading });
}

/** The store ports one run reads and writes through — each REQUIRED, built by the verb's composition root. */
export interface MachineCapacityPorts {
  /** The supervisor stream the hold and alert events are published to. */
  readonly events: SupervisorEventPort;
  /** The dispatch register `--json` carries the standing of. */
  readonly dispatches: MachineDispatchPort;
  /** The owner's disk limits setting, read once before the synchronous machine reading. */
  readonly limits: DiskLimitPort;
}

/**
 * Run the `machine capacity` verb over an injected logger and read seams — the testable shell.
 *
 * @param argv the full process argv (verb tail starts at index 4 — `machine capacity <tail>`)
 * @param log the diagnostic + data sinks
 * @param nowIso the current time, for the published event
 * @param ports the supervisor stream, the dispatch register and the disk limits setting — required, never defaulted
 * @param depsFor builds the read seams for a resolved `topN`, state home and owner's setting — defaults to the real
 *   `top`/`ps`/`sysctl`/`df`/`git` subprocesses; a test passes a fake that returns fixed text instead
 * @param clock the wait's time source — a test passes a fake so `--wait` never really sleeps
 * @param readPlans reads every Claude and Codex plan once — defaults to the real gauge reads; a test passes
 *   fixed inputs so no keychain, network or Codex app-server is touched
 * @param recordReading appends `--record-reading`'s reading to the ledger — defaults to the real store; a test
 *   passes a fake that refuses
 * @returns `EXIT_OK` when nothing crossed an alert or hold threshold, `EXIT_ERROR` when one did (a finding,
 *   not a broken tool — this verb is `diagnostic`; `--json`'s `hold` field says which) or when a
 *   `--record-reading` append was refused or `--json` could not read the dispatch register (no document is printed),
 *   `EXIT_USAGE` on a bad flag or `--record-reading` without `--json`,
 *   and under `--wait` `EXIT_DEFERRED` when the timeout passed with the HOLD still on. A plan that could not be
 *   read never changes the exit: it is an unreadable ceiling in the report, not a machine finding.
 */
export async function runMachineCapacityWithDeps({
  argv,
  log,
  nowIso,
  ports,
  depsFor = productionMachineCapacityDeps,
  clock = realWaitClock(),
  readPlans = readPlanCeilings,
  recordReading = (input) => recordReadingInStore({ ...input }),
}: {
  argv: readonly string[];
  log: Pick<Logger, "error" | "out">;
  nowIso: string;
  ports: MachineCapacityPorts;
  depsFor?: MachineCapacityDepsFor;
  clock?: WaitClock;
  readPlans?: PlanReader;
  recordReading?: RecordCapacityReading;
}): Promise<number> {
  const rest = argv.slice(4);
  if (rest.includes("--help") || rest.includes("-h")) {
    log.out({ line: MACHINE_CAPACITY_USAGE });
    return EXIT_OK;
  }
  const resolved = capacityRunOptions({ log, rest });
  if (resolved.isErr()) {
    return resolved.error;
  }
  const options = resolved.value;
  const { brief, full, home, json, recordBy, topN } = options;
  // The owner's setting is read from the store FIRST: the machine reading is synchronous, and an outage is carried
  // into it as an unreadable setting — no disk limit judged — never as calculated limits.
  const setting = await diskLimitSettingRead({ home, limits: ports.limits });
  const deps = depsFor({ home, setting, topN });
  const read = (): MachineCapacityReport => readMachineCapacity({ deps, topN });
  if (options.wait.wait) {
    return runCapacityWait({ clock, log, nowIso: () => nowIso, options, ports, read, readPlans, recordReading });
  }
  // The plans are read to completion BEFORE the machine: the machine read is synchronous and would starve an
  // in-flight Claude probe past its timeout (`../../../capacity/readCeilings.ts`), and read second the machine
  // sample is the fresher of the two, which is the one a hold is judged on.
  const plans = await readPlans({ home, nowIso });
  const report = read();
  await publishCapacityEvents({ events: ports.events, home, log, nowIso, report });
  const ceilings = ceilingsFor({ nowIso, plans, report });
  const printed = await printReport({
    brief,
    ceilings,
    dispatches: ports.dispatches,
    full,
    home,
    json,
    log,
    nowIso,
    recordBy,
    report,
  });
  return exitAfterPrinting({ exit: findingExit({ report }), log, printed, recordReading });
}

/**
 * Run the `machine capacity` verb.
 *
 * @param argv the full process argv (verb tail starts at index 4 — `machine capacity <tail>`)
 * @returns the process exit code — see {@link runMachineCapacityWithDeps}
 */
export async function runMachineCapacity(argv: readonly string[]): Promise<number> {
  return runMachineCapacityWithDeps({
    argv,
    log: logger,
    nowIso: new Date().toISOString(),
    ports: { dispatches: machineDispatchPort(), events: supervisorEventPort(), limits: diskLimitPort() },
  });
}

export const machineCapacityCommand = defineCommand({ run: runMachineCapacity });
