/**
 * `slopweaver events tail` — read the supervisor stream, from where you left off.
 *
 * Two modes, and the difference is the one that matters to a supervisor:
 *
 * - **Drain** (default): read from the cursor to the end of the stream, print, advance the cursor, exit. It is
 *   a store read, page by page, so it needs no deadline at all — unlike a socket subscription, there is
 *   nothing to wait for and no quiet timer to get wrong.
 * - **`--follow`**: keep reading as the stream grows. This is the wake-on-signal shape, so a listener death
 *   reaches a watching session in about a second instead of at the next twenty-minute sweep.
 *
 * Positions are stream `seq`s (`src/events/store.ts`); a named cursor is a store row, written by compare-and-set
 * and never retried, so two runs draining one name cannot both advance it.
 *
 * ## Why it exits 3 on an alert
 *
 * The verb is a DIAGNOSTIC in the same sense `listen status` is: `EXIT_EXPECTED_EMPTY` means it ran
 * perfectly and found something. So `slopweaver events tail --cursor supervisor || <surface it>` is a whole
 * supervision idiom in one line, and a caller that reads only the exit code still cannot miss a death. A
 * quiet stream — the healthy case — exits 0.
 *
 * A GAP exits 3 too. The reader's position is past the stream's end, so the store was reset under it and
 * events between its last position and the new start are gone; saying so loudly is the whole difference
 * between a cursor and a guess.
 */
import { slopweaverHome } from "../../../config.js";
import {
  SUPERVISOR_EVENT_SEVERITIES,
  SUPERVISOR_EVENT_SOURCES,
  type SupervisorEventSeverity,
  type SupervisorEventSource,
} from "../../../events/event.js";
import { type SupervisorEventPort, supervisorEventPort } from "../../../events/store.js";
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { booleanFlagsOf, type FlagSpec, type ParsedFlags, parseFlags, stringFlagsOf } from "../../parseFlags.js";
import { follow, onePass, recordCursor } from "./tailDrain.js";
import { resolveTailStart } from "./tailStart.js";
import { EVENTS_TAIL_USAGE } from "./tailUsage.js";

/** Where this family's own arguments start in `process.argv`: `[node, cli, events, <verb>, …]`, so FOUR. */
const VERB_ARG_OFFSET = 4;

/** The verb's flag spec. */
const TAIL_SPEC: FlagSpec = {
  boolean: ["follow", "json"],
  string: ["cursor", "deadline-ms", "home", "kind", "limit", "min-severity", "since", "source"],
};

/** `events tail`'s advertised flags, for the help-truth ratchet. */
export const EVENTS_TAIL_FLAG_NAMES: readonly string[] = [
  ...stringFlagsOf({ spec: TAIL_SPEC }),
  ...booleanFlagsOf({ spec: TAIL_SPEC }),
]
  .map((name) => `--${name}`)
  .toSorted();

/**
 * Parse `events tail`'s flags. Exported so the help-truth ratchet pushes every advertised flag through the
 * REAL parser rather than comparing two declarations with each other.
 *
 * @param rest the argv after the verb
 * @returns the parsed flags, or every rejection
 */
export function parseEventsTailArgs({ rest }: { rest: readonly string[] }): Result<ParsedFlags> {
  return parseFlags({ args: rest, spec: TAIL_SPEC });
}

/** Everything the verb decided from its flags, before any file is opened. */
export interface EventsTailRequest {
  readonly cursorName: string | undefined;
  readonly since: number | undefined;
  readonly source: SupervisorEventSource | undefined;
  readonly kinds: readonly string[];
  readonly minSeverity: SupervisorEventSeverity;
  readonly limit: number | undefined;
  readonly follow: boolean;
  readonly deadlineMs: number | undefined;
  readonly asJson: boolean;
  readonly home: string;
}

/** Read one flag as a non-negative integer, or the rejection naming it. */
function integerFlag({
  name,
  values,
}: {
  name: string;
  values: Readonly<Record<string, string | boolean>>;
}): Result<number | undefined> {
  const raw = values[name];
  if (raw === undefined || typeof raw === "boolean") {
    return ok(undefined);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return err([`--${name} must be a non-negative whole number, not ${JSON.stringify(raw)}`]);
  }
  return ok(parsed);
}

/** Read a flag constrained to a closed set of strings, or the rejection listing what is allowed. */
function choiceFlag<T extends string>({
  allowed,
  name,
  values,
}: {
  allowed: readonly T[];
  name: string;
  values: Readonly<Record<string, string | boolean>>;
}): Result<T | undefined> {
  const raw = values[name];
  if (raw === undefined || typeof raw === "boolean") {
    return ok(undefined);
  }
  const match = allowed.find((candidate) => candidate === raw);
  return match === undefined ? err([`--${name} must be one of ${allowed.join(", ")}, not ${raw}`]) : ok(match);
}

/** The severity floor `--min-severity` asked for; with no flag every event passes, so the floor is `info`. */
function severityFloor({ chosen }: { chosen: Result<SupervisorEventSeverity | undefined> }): SupervisorEventSeverity {
  const named = chosen.isOk() ? chosen.value : undefined;
  if (named === undefined) {
    return "info";
  }
  return named;
}

/**
 * Fold parsed flags into the request, accumulating EVERY rejection rather than stopping at the first — a
 * caller who got two flags wrong should be told both times, not made to run it twice.
 *
 * @param parsed the already-tokenized flags
 * @returns the request, or every rejection
 */
export function eventsTailRequest({ parsed }: { parsed: ParsedFlags }): Result<EventsTailRequest> {
  const values = parsed.values;
  const since = integerFlag({ name: "since", values });
  const limit = integerFlag({ name: "limit", values });
  const deadline = integerFlag({ name: "deadline-ms", values });
  const source = choiceFlag({ allowed: SUPERVISOR_EVENT_SOURCES, name: "source", values });
  const minSeverity = choiceFlag({ allowed: SUPERVISOR_EVENT_SEVERITIES, name: "min-severity", values });
  const cursorName = values["cursor"];
  // An explicitly empty name is unusable, never "no cursor": read as absent, it skipped the name check.
  const emptyCursor = cursorName === "" ? ["--cursor was given an empty name — pass the cursor's name itself"] : [];
  const rejections = [
    ...[since, limit, deadline, source, minSeverity].flatMap((result) => (result.isErr() ? [...result.error] : [])),
    ...emptyCursor,
  ];
  if (rejections.length > 0) {
    return err(rejections);
  }
  const home = values["home"];
  const kind = values["kind"];
  return ok({
    asJson: values["json"] === true,
    cursorName: typeof cursorName === "string" && cursorName.length > 0 ? cursorName : undefined,
    deadlineMs: deadline.isOk() ? deadline.value : undefined,
    follow: values["follow"] === true,
    home: typeof home === "string" && home.length > 0 ? home : slopweaverHome(),
    kinds:
      typeof kind === "string"
        ? kind
            .split(",")
            .map((part) => part.trim())
            .filter((part) => part.length > 0)
        : [],
    limit: limit.isOk() ? limit.value : undefined,
    minSeverity: severityFloor({ chosen: minSeverity }),
    since: since.isOk() ? since.value : undefined,
    source: source.isOk() ? source.value : undefined,
  });
}

/**
 * `slopweaver events tail` — drain or follow the supervisor stream.
 *
 * @param argv the full process argv
 * @returns the process exit code
 */
export const eventsTailCommand = defineCommand({
  run: (argv) => runEventsTail({ events: supervisorEventPort(), rest: argv.slice(VERB_ARG_OFFSET) }),
});

/**
 * The verb over whichever supervisor stream it is handed — production's, or a unit test's in-memory one.
 *
 * @param events the supervisor stream
 * @param rest the argv after the verb
 * @returns the process exit code
 */
export async function runEventsTail({
  events,
  rest,
}: {
  events: SupervisorEventPort;
  rest: readonly string[];
}): Promise<number> {
  const parsed = parseEventsTailArgs({ rest });
  if (parsed.isErr()) {
    return refuse({ errors: parsed.error });
  }
  const request = eventsTailRequest({ parsed: parsed.value });
  if (request.isErr()) {
    return refuse({ errors: request.error });
  }
  const start = await resolveTailStart({ events, request: request.value });
  if (start.isErr()) {
    // An unusable cursor NAME is a usage mistake and gets the usage text; a cursor ROW that cannot be used, or
    // a store that cannot be reached, is not, so it prints its own way out and exits 1.
    if (start.error.code === "CURSOR_NAME_UNUSABLE") {
      return refuse({ errors: [start.error.message] });
    }
    logger.error({ msg: `events tail: ${start.error.message}` });
    return EXIT_ERROR;
  }
  if (request.value.follow) {
    return follow({ events, request: request.value, start: start.value });
  }
  const pass = await onePass({ events, fromSeq: start.value.afterSeq, request: request.value });
  if (pass.isErr()) {
    logger.error({ msg: `events tail: ${pass.error.message}` });
    return EXIT_ERROR;
  }
  await recordCursor({
    afterSeq: pass.value.afterSeq,
    events,
    request: request.value,
    revision: start.value.cursorRevision,
  });
  return pass.value.alerted || pass.value.gap ? EXIT_EXPECTED_EMPTY : EXIT_OK;
}

/** Print every rejection plus the usage line, and return the usage exit code. */
function refuse({ errors }: { errors: readonly string[] }): number {
  for (const error of errors) {
    logger.error({ msg: error });
  }
  logger.error({ msg: EVENTS_TAIL_USAGE });
  return EXIT_USAGE;
}
