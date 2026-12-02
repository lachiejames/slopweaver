/**
 * How a finished `fleet resume` pass is printed and what it exits with — shared by the whole pass and the one-seat pass.
 */
import { logger } from "#lib/logger.js";

import { resumeFinishLine } from "../../../fleet/resumeShell.js";
import { EXIT_DEFERRED, EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK } from "../../exitCodes.js";
import type { FleetResumeResult } from "./resumePassState.js";

/**
 * The exit code an attempt's outcome reads as.
 *
 * @param result how the pass ended
 * @returns 0 healthy, 3 a step only the owner can take, 4 deferred, 1 failed
 */
export function resumeExit({ result }: { result: FleetResumeResult }): number {
  switch (result.outcome) {
    case "healthy":
      return EXIT_OK;
    case "hand-step":
      return EXIT_EXPECTED_EMPTY;
    case "deferred":
      return EXIT_DEFERRED;
    case "failed":
      return EXIT_ERROR;
    default: {
      const unreachable: never = result.outcome;
      return unreachable;
    }
  }
}

/**
 * The pass's lines and its finish line, or the whole result as one JSON line.
 *
 * @param json whether `--json` was passed
 * @param result how the pass ended
 */
export function printResume({ json, result }: { json: boolean; result: FleetResumeResult }): void {
  if (json) {
    logger.out({ line: JSON.stringify(result) });
    return;
  }
  for (const line of result.lines) {
    logger.out({ line });
  }
  logger.out({ line: resumeFinishLine({ finish: result }) });
}
