/**
 * `session re-seat`'s flags, read once at the verb boundary — the pass itself is `./reSeat.ts`'s.
 */
import { slopweaverHome } from "../../../config.js";
import { logger } from "../../../lib/logger.js";
import { DEFAULT_WAIT_TIMEOUT_SECONDS } from "../../../wait/loop.js";
import { EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { boolFlag, numberFlag, parseSessionArgs, sessionUsage, stringFlag, VERB_ARG_OFFSET } from "./core.js";

/**
 * `session re-seat`'s flags, read once — or the exit code help or a usage error already settled.
 *
 * @param argv the full process argv
 * @returns the flags, or the exit code to return
 */
export function reSeatArgs({ argv }: { argv: readonly string[] }):
  | { kind: "exit"; code: number }
  | {
      kind: "run";
      dryRun: boolean;
      home: string;
      json: boolean;
      namedHome: string | undefined;
      timeoutSeconds: number;
    } {
  const verb = "re-seat";
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    logger.out({ line: sessionUsage({ verb }) });
    return { code: EXIT_OK, kind: "exit" };
  }
  const parsed = parseSessionArgs({ rest, verb });
  if (parsed.isErr()) {
    parsed.error.forEach((error) => {
      logger.error({ msg: error });
    });
    logger.error({ msg: sessionUsage({ verb }) });
    return { code: EXIT_USAGE, kind: "exit" };
  }
  const timeout = numberFlag({ name: "timeout-seconds", parsed: parsed.value });
  if ("error" in timeout) {
    logger.error({ msg: `session re-seat: ${timeout.error}` });
    return { code: EXIT_USAGE, kind: "exit" };
  }
  let timeoutSeconds = DEFAULT_WAIT_TIMEOUT_SECONDS;
  if (timeout.value !== undefined) {
    timeoutSeconds = timeout.value;
  }
  const namedHome = stringFlag({ name: "home", parsed: parsed.value });
  let home = slopweaverHome();
  if (namedHome !== undefined) {
    home = namedHome;
  }
  const dryRun = boolFlag({ name: "dry-run", parsed: parsed.value });
  const json = boolFlag({ name: "json", parsed: parsed.value });
  return { dryRun, home, json, kind: "run", namedHome, timeoutSeconds };
}
