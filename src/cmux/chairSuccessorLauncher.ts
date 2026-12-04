/**
 * The one spawn that may pin Fable with no `ALLOW_FABLE_OVERRIDE`: a supervisor successor the chair-successor
 * launcher opens, for a Recovery press or the control plane's chair hand-off
 * (`cli/commands/supervisor/chairSuccessorLaunch.ts`).
 *
 * MEASURED, the cause this closes: without the launcher, a Recovery successor spawn — `cmux spawn <doc> --harness app
 * --driver claude --model fable`, run in-process by the desktop app's `fleet recover` — exits 2 on `./modelPin.ts`'s
 * Fable refusal, because the app's child never carries the override, so every Claude plan that passes its check
 * fails to seat and the press falls to a Codex plan whose chair can never take the pin. Reproduce the refusal with
 * `yarn vitest run --config config/vitest/unit.ts src/__tests__/unit/cli/commands/supervisor/chairSuccessorLaunch.test.ts`:
 * its typed `runCmuxSpawn` case is that exit 2 on a supervisor doc.
 *
 * Two halves, BOTH required, never either:
 *
 * - **The call.** {@link CHAIR_SUCCESSOR_LAUNCHER} travels as a value from the launcher into the spawn's resolvers,
 *   never as an argv flag or an environment variable, so a `cmux spawn` typed into a shell cannot name it. A typed
 *   `cmux spawn <supervisor doc> --model fable` keeps the ordinary refusal and its `fable-worker` hatch.
 * - **The doc.** A launcher spawn whose doc is not `role: supervisor` is refused once the doc is read, whatever its
 *   model, so the launcher cannot carry an ordinary worker past the refusal either.
 *
 * Pure: the argv's model, the environment already read and the doc's role in, a refusal sentence or `undefined` out.
 * Only `chairSuccessorLaunch.ts` names the constant in production, and a unit test holds that
 * (`chairSuccessorLauncherOwnership.test.ts`): an exported value is no capability by itself.
 */
import type { HandoverDoc } from "../handover/doc.js";
import { isFableModel, spawnModelRefusal } from "./modelPin.js";

/** The marker the chair-successor launcher hands a spawn it runs in-process. */
export interface ChairSuccessorLauncher {
  readonly kind: "chair-successor-launcher";
}

/** The launcher's own marker; production names it in `cli/commands/supervisor/chairSuccessorLaunch.ts` alone. */
export const CHAIR_SUCCESSOR_LAUNCHER: ChairSuccessorLauncher = Object.freeze({ kind: "chair-successor-launcher" });

/*
 * Identity, never shape: the interface is structural, so `{ kind: "chair-successor-launcher" }` built anywhere
 * type-checks as a marker. Only the one frozen value above is the launcher; a look-alike is an ordinary spawn.
 */
function isTheLauncher({ launcher }: { launcher: ChairSuccessorLauncher | undefined }): boolean {
  return launcher === CHAIR_SUCCESSOR_LAUNCHER;
}

/**
 * Why a spawn must not proceed with the `--model` it was (not) given: `./modelPin.ts`'s refusal, except that a Fable
 * pin the chair-successor launcher ran is let through here and settled by {@link launcherDocRefusal} once the doc is
 * read. The missing-model refusal is never lifted, and an open `fable-worker` hatch still admits a typed spawn.
 *
 * @param launcher the launcher's marker when the chair-successor launcher runs this spawn, else `undefined`
 * @param env the spawning process's environment, for the `fable-worker` hatch
 * @param model the `--model` value, or `undefined` when the flag was omitted
 * @param slug the doc's slug, for the re-run line
 * @returns the refusal sentence, or `undefined` when the pin stands
 */
export function argvModelRefusal({
  launcher,
  env,
  model,
  slug,
}: {
  launcher: ChairSuccessorLauncher | undefined;
  env: Readonly<Record<string, string | undefined>>;
  model: string | undefined;
  slug: string;
}): string | undefined {
  const refusal = spawnModelRefusal({ env, model, slug });
  const launchedFable = isTheLauncher({ launcher }) && model !== undefined && isFableModel({ model });
  if (launchedFable) {
    return undefined;
  }
  return refusal;
}

/**
 * Why a spawn the chair-successor launcher ran must not open this doc: it is not `role: supervisor`. A spawn the
 * launcher did not run is never refused here.
 *
 * @param launcher the launcher's marker when the chair-successor launcher runs this spawn, else `undefined`
 * @param role the doc's declared `role:`, `undefined` when it names none
 * @param slug the doc's slug, for the refusal
 * @returns the refusal sentence, or `undefined` when the doc may open
 */
export function launcherDocRefusal({
  launcher,
  role,
  slug,
}: {
  launcher: ChairSuccessorLauncher | undefined;
  role: HandoverDoc["role"];
  slug: string;
}): string | undefined {
  if (!isTheLauncher({ launcher }) || role === "supervisor") {
    return undefined;
  }
  const named = role === undefined ? "names no role" : `is role: ${role}`;
  return (
    `the chair-successor launcher seats a supervisor and nothing else, and ${slug}'s doc ${named}. Write the ` +
    `successor doc with \`role: supervisor\`, or spawn this doc as an ordinary seat with \`slopweaver cmux spawn\``
  );
}
