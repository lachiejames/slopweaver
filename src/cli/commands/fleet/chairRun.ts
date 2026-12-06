/**
 * `slopweaver fleet chair` — whether the supervisor is live, starting, down or cannot be told, read exactly as a
 * Recovery press reads it before it opens anything (`./recoverChair.ts`'s `readRecoveryChairVerdict`), and nothing
 * more: no run is reaped, no takeover gate runs and neither the fleet's nor the Recovery pass's lock is taken. Run
 * from inside a cmux seat, its cmux read is that seat's cmux call like any other (`../../../cmux/insideCalls.ts`): it
 * stamps the call's outcome under the home, and a timed-out one declines cmux's allowlisted dialog under that
 * recovery's own lock. Run from outside cmux, as the app runs it, none of that applies.
 *
 * It is built for a reader that polls it and starts one Recovery pass itself when the chair stays down, keyed on the
 * down reading's outage key (`../../../fleet/fleetChairReport.ts`).
 * That is why it reads the host, the pin and cmux rather than `fleet health`'s colours: health reads the Slack loop
 * and the credential keep-alive too, and either one red would read a running chair as a fleet that is down.
 *
 * Every reading exits 0, an unknown one included: the document is the signal, and the app parses it. `--json` prints
 * it as one line; without it, one line for a person.
 */
import { logger } from "#lib/logger.js";

import { type FleetChairReport, fleetChairReportOf } from "../../../fleet/fleetChairReport.js";
import type { RecoveryChairVerdict } from "../../../fleet/recoveryChairReading.js";
import { listApp } from "../../../fleet/recoveryHost.js";
import { APP_SOCKET_ROOT, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_OK } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { boolFlag, stringFlag } from "./core.js";
import { fleetFlagsOnly } from "./flagsOnly.js";
import { readRecoveryChairVerdict } from "./recoverChair.js";

/** The one effect the verb runs over. */
export interface FleetChairDeps {
  /**
   * The supervisor as the pin record, the desktop app and cmux say it is.
   *
   * @param options the state home the pin record lives under
   * @returns the verdict, never an effect
   */
  readonly verdict: (options: { home: string }) => Promise<RecoveryChairVerdict>;
}

/** One line for a person. */
function personLine({ report }: { report: FleetChairReport }): string {
  if (report.kind === "down") {
    return `supervisor down (${report.outageKey}): ${report.why}`;
  }
  return `supervisor ${report.kind}: ${report.why}`;
}

/**
 * `fleet chair` over the read it runs on — the verb's whole body.
 *
 * @param argv the full process argv
 * @param deps the supervisor read
 * @returns 0 on every reading, 2 on a usage error
 */
export async function fleetChair({ argv, deps }: { argv: readonly string[]; deps: FleetChairDeps }): Promise<number> {
  const parsed = fleetFlagsOnly({ argv, verb: "chair" });
  if (typeof parsed === "number") {
    return parsed;
  }
  const home = resolveHome({ named: stringFlag({ name: "home", parsed }) });
  const report = fleetChairReportOf({ verdict: await deps.verdict({ home }) });
  if (boolFlag({ name: "json", parsed })) {
    logger.out({ line: JSON.stringify(report) });
    return EXIT_OK;
  }
  logger.out({ line: personLine({ report }) });
  return EXIT_OK;
}

/** The real read: the installed app over its socket, the home's pin record, and cmux for a cmux pin. */
async function realVerdict({ home }: { home: string }): Promise<RecoveryChairVerdict> {
  const transport = socketAppTransport({ root: APP_SOCKET_ROOT });
  return readRecoveryChairVerdict({ home, host: { list: async () => listApp({ transport }) } });
}

/**
 * `fleet chair` — whether the supervisor is down, and the outage key the app keys its one automatic pass on.
 *
 * @param argv the full process argv
 * @returns the exit code {@link fleetChair} answers
 */
export async function runFleetChair(argv: readonly string[]): Promise<number> {
  return fleetChair({ argv, deps: { verdict: realVerdict } });
}

export const fleetChairCommand = defineCommand({ run: runFleetChair });
