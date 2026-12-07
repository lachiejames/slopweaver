/**
 * `session attribute`'s flags, validated into one request before anything is read: the axis, the whole-day window,
 * where the state home and the transcript corpus are, how many rows to print and whether to print JSON.
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { err, ok, type Result } from "#lib/result.js";

import { type AttributionError, AttributionErrors } from "../../../sessions/attributionErrors.js";
import { ATTRIBUTION_AXES, type AttributionAxis } from "../../../sessions/attributionPlace.js";
import { type AttributionWindow, attributionWindow } from "../../../sessions/attributionWindow.js";
import { resolveHome } from "../../optionParsers.js";
import { boolFlag, numberFlag, numberFlagOr, parseSessionArgs, stringFlag } from "./core.js";

/** How many attributed rows the text prints before folding the rest into one line. */
const DEFAULT_LIMIT = 30;

/** The flags, validated before any read. */
export interface AttributeRequest {
  readonly axis: AttributionAxis;
  readonly window: AttributionWindow;
  readonly home: string;
  readonly projectsDir: string;
  readonly limit: number;
  readonly json: boolean;
}

/** Whether a flag value names an axis. */
function isAxis(value: string): value is AttributionAxis {
  return (ATTRIBUTION_AXES as readonly string[]).includes(value);
}

/**
 * Validate every flag into one request, before anything is read.
 *
 * @param rest the verb's argument tail
 * @param nowIso when the read runs, whose UTC day the window ends at
 * @returns the request, or the first thing wrong with the flags
 */
export function attributeRequestOf({
  rest,
  nowIso,
}: {
  rest: readonly string[];
  nowIso: string;
}): Result<AttributeRequest, AttributionError> {
  const parsed = parseSessionArgs({ rest, verb: "attribute" });
  if (parsed.isErr()) {
    return err(AttributionErrors.flagsRefused({ problems: parsed.error }));
  }
  const flags = parsed.value;
  if (flags.positionals.length > 0) {
    return err(AttributionErrors.flagsRefused({ problems: [`unexpected argument ${flags.positionals.join(" ")}`] }));
  }
  const by = stringFlag({ name: "by", parsed: flags });
  if (by === undefined || !isAxis(by)) {
    return err(AttributionErrors.axisUnknown({ axes: ATTRIBUTION_AXES, by }));
  }
  const days = numberFlag({ name: "days", parsed: flags });
  const limit = numberFlagOr({ fallback: DEFAULT_LIMIT, name: "limit", parsed: flags });
  if ("error" in days || "error" in limit) {
    const problems = [days, limit].flatMap((read) => ("error" in read ? [read.error] : []));
    return err(AttributionErrors.flagsRefused({ problems }));
  }
  const window = attributionWindow({
    days: days.value,
    observedAtIso: nowIso,
    since: stringFlag({ name: "since", parsed: flags }),
  });
  if (window.isErr()) {
    return err(window.error);
  }
  let projectsDir = join(homedir(), ".claude", "projects");
  const named = stringFlag({ name: "projects-dir", parsed: flags });
  if (named !== undefined) {
    projectsDir = named;
  }
  return ok({
    axis: by,
    home: resolveHome({ named: stringFlag({ name: "home", parsed: flags }) }),
    json: boolFlag({ name: "json", parsed: flags }),
    limit: limit.value,
    projectsDir,
    window: window.value,
  });
}
