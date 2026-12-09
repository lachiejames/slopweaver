/**
 * `machine capacity`'s flags: the spec, the parser the help-truth ratchet probes, and the run's resolved options.
 * Split out of `./capacity.ts` along the seam its argv draws — everything here refuses or resolves before any
 * machine read, and that file is the shell that reads, prints and records.
 */
import { slopweaverHome } from "../../../config.js";
import type { Logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { DEFAULT_TOP_N } from "../../../live/machine/capacity.js";
import { parseWaitOptions, WAIT_FLAG_SPEC, type WaitOptions } from "../../../wait/flags.js";
import { EXIT_USAGE } from "../../exitCodes.js";
import { booleanFlagsOf, type FlagSpec, type ParsedFlags, parseFlags, stringFlagsOf } from "../../parseFlags.js";
import { RECORD_READING_NEEDS_JSON } from "./capacityReading.js";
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

/** The flags one run resolved, shared by the single read and the `--wait` path. */
export interface CapacityRunOptions {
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
 *
 * @param rest the argv tail after the verb
 * @param log where a refusal's lines are said
 * @returns the resolved options, or the usage exit
 */
export function capacityRunOptions({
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
