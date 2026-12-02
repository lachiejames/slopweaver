/**
 * The recording launcher one spawn opens through, for the harness its deps were built for — shared by `cmux spawn`
 * (`../cli/commands/cmux/spawnLaunch.ts`) and the bot's turn lane (`../cli/commands/turn/dispatchFreshSession.ts`,
 * `../cli/commands/turn/reviewOpen.ts`), so a bot worker or reviewer comes up on the app exactly the way a handover
 * seat does: the same credential gate, the same card lease, and its ledger row written by the one recorder.
 *
 * The deps arrive tagged with their harness (`./recordedSpawn.ts`'s `HarnessSpawnDeps`), so the app arm sees only
 * `AppSpawnDeps` and cannot reach a cmux connection it was never handed.
 */
import { resolve } from "node:path";

import { type AppSpawnDeps, codexBrowserDoorFor } from "../cmux/spawnDeps.js";
import { slopweaverHome } from "../homeDir.js";
import { appHarnessAmbientCredential } from "./appCredentialContext.js";
import { appSessionLauncherOver } from "./appLaunch.js";
import { APP_SOCKET_ROOT, socketAppTransport } from "./appSocketTransport.js";
import { cmuxSessionLauncherOver } from "./cmuxLaunch.js";
import type { SessionLauncher } from "./launch.js";
import type { HarnessSpawnDeps } from "./recordedSpawn.js";
import { recordingSessionLauncher } from "./recordingHarness.js";
import { sessionLedgerDeps } from "./sessionLedger.js";

/**
 * The state home a spawn records under, absolute: the one it named, else the environment's own. Absolute because an
 * app session's card closes it from the app's own working directory, where a relative home names somewhere else.
 *
 * @param home the state home the spawn named, `undefined` for the environment's own
 * @returns the home, resolved to an absolute path
 */
export function absoluteLedgerHome({ home }: { home: string | undefined }): string {
  if (home === undefined) {
    return resolve(slopweaverHome());
  }
  return resolve(home);
}

/**
 * The launcher one spawn's harness opens through, over exactly the deps that harness was given, before any recorder.
 *
 * @param harnessDeps the spawn effects, tagged with the harness they are for
 * @param continuing the app session an app `resume` continues, when one does
 * @param home the state home the spawn named, `undefined` for the environment's own
 * @param launchVerb the verb launching, as a Codex browser-door refusal names it (`cmux spawn --harness app`)
 * @returns the launcher
 */
function sessionLauncherForHarness({
  harnessDeps,
  continuing,
  home,
  launchVerb,
}: {
  harnessDeps: HarnessSpawnDeps;
  continuing: string | undefined;
  home: string | undefined;
  launchVerb: string;
}): SessionLauncher {
  switch (harnessDeps.harness) {
    case "app": {
      const appDeps: AppSpawnDeps = harnessDeps.deps;
      return appSessionLauncherOver({
        continuing,
        deps: {
          codexBrowserDoorAt: ({ codexPath }) => codexBrowserDoorFor({ codexPath, launch: launchVerb }),
          ensureWorktree: appDeps.ensureWorktree,
          // Judged against what the app's Claude worker presents, never this shell's own environment.
          gateClaudeCredential: async ({ plan: seat }) =>
            appDeps.gateCredentialStore({
              ambient: appHarnessAmbientCredential({ inherited: process.env }),
              plan: seat,
            }),
          resolvePluginDir: appDeps.resolvePluginDir,
        },
        // Always named, and absolute: the card's close runs in the app's own environment and checkout, so an
        // omitted home there would be the APP's default, not the one this spawn's row was written under.
        ledgerHome: absoluteLedgerHome({ home }),
        // Only an EXPLICIT --home confines the seat's verbs; none sends no key, which any older app accepts.
        stateHome: home === undefined ? undefined : resolve(home),
        transport: socketAppTransport({ root: APP_SOCKET_ROOT }),
      });
    }
    case "cmux":
      return cmuxSessionLauncherOver({ deps: harnessDeps.deps });
    default: {
      const unhandled: never = harnessDeps;
      throw new Error(`no launcher for harness deps ${String(unhandled)}`);
    }
  }
}

/**
 * {@link sessionLauncherForHarness} behind the recorder, so every session it opens gets its ledger row from what the
 * launch did — the only way a production launch outside `cmux spawn`'s own composition reaches a host.
 *
 * @param harnessDeps the spawn effects, tagged with the harness they are for
 * @param continuing the app session an app `resume` continues, when one does
 * @param home the state home the spawn named, `undefined` for the environment's own
 * @param launchVerb the verb launching, as a Codex browser-door refusal names it
 * @returns the recording launcher
 */
export function recordingLauncherForHarness({
  harnessDeps,
  continuing,
  home,
  launchVerb,
}: {
  harnessDeps: HarnessSpawnDeps;
  continuing: string | undefined;
  home: string | undefined;
  launchVerb: string;
}): SessionLauncher {
  return recordingSessionLauncher({
    implementation: harnessDeps.harness,
    launcher: sessionLauncherForHarness({ continuing, harnessDeps, home, launchVerb }),
    ledger: sessionLedgerDeps({ home }),
  });
}
