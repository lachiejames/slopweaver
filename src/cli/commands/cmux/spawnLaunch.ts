/**
 * `cmux spawn`'s one launch, through the session harness seam (`../../../sessionHarness/launch.ts`): the recording
 * launcher writes the session's ledger row from what the launch DID, and the outcome comes back in cmux's own shapes
 * so `./run.ts` renders, records and reports exactly what it did before the seam. The deps arrive tagged with their
 * harness (`../../../sessionHarness/recordedSpawn.ts`'s `HarnessSpawnDeps`), so an app launch never holds cmux's.
 *
 * Which act it calls — `open` or `resume` — is the run journal's, by the same phase that picks the pickup line's
 * `start` versus `resume` (`../../../cmux/pickupCommand.ts`'s `launchOperationForRun`), EXCEPT that an app spawn
 * continuing an open app session always resumes it (`../../../sessionHarness/appContinuation.ts`'s
 * `launchActForSpawn`): that row exists even when the journal never reached `started`. Which session it continues
 * was decided once, before the Codex seat was routed, and rides the plan (`./spawnPlanBuild.ts`'s
 * `ContinuingSpawnPlan`); it is never re-read here. The pickup line is re-read at delivery and carries its own act,
 * which the recorder writes, so a journal that moved while the spawn waited for capacity or booted cannot record one
 * act beside the other's line — and a dispatch-only journal resumes the session yet still sends `handover start`.
 */
import { launchOperationForRun } from "../../../cmux/pickupCommand.js";
import type { SpawnOutcome } from "../../../cmux/spawn.js";
import type { HandoverDoc } from "../../../handover/doc.js";
import type { RunEvent } from "../../../handover/ledger.js";
import { err, ok } from "../../../lib/result.js";
import { launchActForSpawn } from "../../../sessionHarness/appContinuation.js";
import { launchSpecFromPlan, spawnedFromOpened, spawnFailureFromLaunch } from "../../../sessionHarness/cmuxLaunch.js";
import { recordingLauncherForHarness } from "../../../sessionHarness/harnessLauncher.js";
import type { HarnessSpawnDeps } from "../../../sessionHarness/recordedSpawn.js";
import type { ContinuingSpawnPlan } from "./spawnPlanBuild.js";
import { currentSpawnPickupCommand } from "./spawnPreflight.js";

/**
 * Open (or resume) the doc's session through the recording launcher of the harness its deps were built for.
 *
 * @param harnessDeps the spawn effects the verb assembled for its harness — a cmux workspace, or a card in the
 *   desktop app — and closes
 * @param plan the resolved spawn plan, carrying the app session this spawn continues when it continues one
 * @param doc the doc the session is for, whose path the pickup line names
 * @param home the state home the ledger and run journal live under
 * @param runEvents the run journal the preflight read, which picks the act to call before the delivery re-read
 * @returns the spawn outcome in cmux's shapes
 */
export async function launchSpawnThroughSeam({
  harnessDeps,
  plan,
  doc,
  home,
  runEvents,
}: {
  harnessDeps: HarnessSpawnDeps;
  plan: ContinuingSpawnPlan;
  doc: Pick<HandoverDoc, "anchor" | "path" | "slug">;
  home: string | undefined;
  runEvents: readonly RunEvent[];
}): Promise<SpawnOutcome> {
  const continuing = plan.continuingAppSessionId;
  const { harness } = harnessDeps;
  const operation = launchActForSpawn({
    continuingSessionId: continuing,
    harness,
    journalOperation: launchOperationForRun({ runEvents }),
  });
  const launcher = recordingLauncherForHarness({
    continuing,
    harnessDeps,
    home,
    launchVerb: "cmux spawn --harness app",
  });
  const launched = await launcher[operation]({
    // The plan's location, never re-derived: the line delivered carries exactly the flags the preview showed.
    resolveInitialMessage: () =>
      currentSpawnPickupCommand({
        docAnchor: doc.anchor,
        docPath: doc.path,
        home,
        location: plan.pickupLocation,
        slug: doc.slug,
      }),
    spec: launchSpecFromPlan({ ledgerKey: plan.slug, plan, slug: plan.slug }),
  });
  if (launched.isErr()) {
    return err(spawnFailureFromLaunch({ failure: launched.error }));
  }
  return ok(spawnedFromOpened({ opened: launched.value }));
}
