/**
 * `fleet resume --dry-run` and `fleet resume <seat>`: both start from the same read-only preview
 * (`./resumeRead.ts`), read through inert deps (`./resumeReadDeps.ts`). A dry run prints it and stops; a named seat
 * is chosen off it and handed, by its stable key, to the one-seat pass (`./resumeSeatRun.ts`).
 *
 * A preview whose reads reached ANY action — a line typed, a pid stopped, a lock taken — prints nothing and exits 1,
 * naming what was reached, so a future code path that acts during a read is loud rather than quiet. Its stores open
 * without catching a `behind` store up: the plan register through `readOnlyPlanRegisterPort`, and the fleet store
 * refusing every row write, so a journal never imported trips rather than being imported. It closes no tab:
 * `--episode`, the only launch that closes its own shell, is refused beside either (`./resumeArgs.ts`).
 */
import { logger } from "#lib/logger.js";

import { fleetPort } from "../../../fleet/port.js";
import {
  chooseResumeSeat,
  type FleetResumePreview,
  type FleetResumeSeatKey,
  narrowPreview,
  renderResumePreview,
} from "../../../fleet/resumePreview.js";
import { storeFleetPort } from "../../../fleet/storePort.js";
import { readOnlyFleetStoreSeams } from "../../../fleet/storeRows.js";
import { planRegisterPort, readOnlyPlanRegisterPort } from "../../../plans/port.js";
import type { CmuxHostReach, CmuxHostSurface } from "../../../sessionHarness/cmuxHost.js";
import { EXIT_DEFERRED, EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK } from "../../exitCodes.js";
import { appResumeProductionDeps } from "./resumeApp.js";
import type { FleetResumeRequest } from "./resumeOpen.js";
import { printResume, resumeExit } from "./resumePrint.js";
import { readResumePreview } from "./resumeRead.js";
import { inertFleetSeams, resumeReadProductionDeps } from "./resumeReadDeps.js";
import { runFleetResumeSeat } from "./resumeSeatRun.js";

/** The preview, narrowed to the named seat when there is one, with that seat's key; or the exit already printed. */
async function previewFor({
  client,
  request,
  seat,
}: {
  client: CmuxHostSurface;
  request: FleetResumeRequest;
  seat: string | undefined;
}): Promise<{ readonly preview: FleetResumePreview; readonly key: FleetResumeSeatKey | undefined } | number> {
  const tripped: string[] = [];
  const deps = resumeReadProductionDeps({
    bootPaceSeconds: request.bootPaceSeconds,
    client,
    fleet: storeFleetPort({ seams: inertFleetSeams({ base: readOnlyFleetStoreSeams(), tripped }) }),
    home: request.home,
    port: readOnlyPlanRegisterPort(),
    tripped,
  });
  const read = await readResumePreview({ deps });
  if (tripped.length > 0) {
    logger.error({ msg: `fleet resume: the read reached an action, so nothing is printed: ${tripped.join(", ")}` });
    return EXIT_ERROR;
  }
  if (read.isErr()) {
    logger.error({ msg: `fleet resume: ${read.error.message}` });
    return EXIT_ERROR;
  }
  const narrowed = narrowToSeat({ preview: read.value, seat });
  if (narrowed.kind === "refused") {
    for (const msg of narrowed.lines) {
      logger.error({ msg });
    }
    return EXIT_EXPECTED_EMPTY;
  }
  return { key: narrowed.key, preview: narrowed.preview };
}

/**
 * The preview narrowed to the seat a name picks, or the lines refusing a name that picked none or several. Pure.
 *
 * @param preview the whole-fleet preview
 * @param seat the name `fleet resume <seat>` was given, or `undefined` for every seat
 * @returns the narrowed preview with the chosen seat's stable key, or the refusal's lines
 */
export function narrowToSeat({
  preview,
  seat,
}: {
  preview: FleetResumePreview;
  seat: string | undefined;
}):
  | { readonly kind: "chosen"; readonly preview: FleetResumePreview; readonly key: FleetResumeSeatKey | undefined }
  | { readonly kind: "refused"; readonly lines: readonly string[] } {
  if (seat === undefined) {
    return { key: undefined, kind: "chosen", preview };
  }
  const choice = chooseResumeSeat({ name: seat, preview });
  if (choice.kind === "not-found") {
    const head = `fleet resume: no resumable seat is named ${seat}`;
    return { kind: "refused", lines: [head, ...choice.available.map((available) => `  ${available}`)] };
  }
  if (choice.kind === "ambiguous") {
    const head = `fleet resume: ${seat} names more than one seat — name one by its workspace ref`;
    return { kind: "refused", lines: [head, ...choice.matches.map((match) => `  ${match}`)] };
  }
  return { key: choice.seat.key, kind: "chosen", preview: narrowPreview({ name: seat, preview, seat: choice.seat }) };
}

/**
 * `fleet resume --dry-run [<seat>]` and `fleet resume <seat>`.
 *
 * @param client the open cmux client
 * @param request the invocation's home and bounds
 * @param seat the seat named, if any
 * @param dryRun whether to print the forecast and stop
 * @param json whether to print one JSON document
 * @returns a dry run's 0, 3 for a name that matched no seat or several, 1 when the read failed or reached an
 *   action; a one-seat pass's own outcome code otherwise
 */
export async function runScopedResume({
  client,
  request,
  seat,
  dryRun,
  json,
}: {
  client: CmuxHostSurface & CmuxHostReach;
  request: FleetResumeRequest;
  seat: string | undefined;
  dryRun: boolean;
  json: boolean;
}): Promise<number> {
  const fleet = fleetPort();
  const chosen = await previewFor({ client, request, seat });
  if (typeof chosen === "number") {
    return chosen;
  }
  if (dryRun || chosen.key === undefined) {
    if (json) {
      logger.out({ line: JSON.stringify(chosen.preview) });
    } else {
      for (const line of renderResumePreview({ preview: chosen.preview })) {
        logger.out({ line });
      }
    }
    return EXIT_OK;
  }
  const ran = await runFleetResumeSeat({
    app: appResumeProductionDeps({ home: request.home }),
    client,
    fleet,
    key: chosen.key,
    port: planRegisterPort(),
    request,
  });
  if (ran.isErr()) {
    logger.error({ msg: `fleet resume: ${ran.error}` });
    return EXIT_DEFERRED;
  }
  printResume({ json, result: ran.value.result });
  return resumeExit({ result: ran.value.result });
}
