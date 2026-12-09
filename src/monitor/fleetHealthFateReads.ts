/**
 * The reads behind each failing row's FATE in `fleet-unhealthy`: the failure holds, the sign-in walls
 * `resync-signed-out` carries and the owner's plan sign-ins, joined with the open hand register and the repairs a
 * seat has taken, then handed to the pure join (`./fleetHealthFate.ts` § rowFatesOf). Split out of
 * `./fleetHealthSource.ts` along that seam: that file reads the window and judges the fleet, this one says what is
 * already happening to each row it found failing.
 */
import { readPlanEmails } from "../hand/planSignIn.js";
import type { HandStep } from "../hand/step.js";
import { loadLiftedRecipeDefinitions } from "../live/automation/definitionStore.js";
import { holdStands } from "../live/automation/failureHold.js";
import type { RecipeStorePorts } from "../live/automation/ports.js";
import { readActiveResyncStates } from "../live/resync/activeState.js";

import { type RowFate, rowFatesOf } from "./fleetHealthFate.js";
import { yourSteps } from "./fleetHealthHand.js";
import { hostOf, signInWallRows } from "./resyncSignedOut.js";
import type { MonitorReading } from "./types.js";

/** The walls the fleet presses itself, by recipe id, in the shape the pure join declares them. */
type FleetPresses = Parameters<typeof rowFatesOf>[0]["fleetPresses"];
/** One wall the fleet presses: the host it stopped at and the `browser sign-in` look that presses it. */
type FleetPress = NonNullable<ReturnType<FleetPresses["get"]>>;

/**
 * Each failing row's fate, joined off the open hand register, the failure holds, the sign-in walls and the repairs a
 * seat has taken (`./fleetHealthFate.ts` § rowFatesOf).
 *
 * @param failing every recipe id failing or dying in the window
 * @param openSteps every open card on the hand register
 * @param repairing the seat's board row, for each row a seat has taken the repair of
 * @param signIn `resync-signed-out`'s reading this same pass
 * @param recipe the recipe registers, for each carried row's newest attempt
 * @returns each failing row's fate, by recipe id
 */
export async function fatesOf({
  home,
  failing,
  openSteps,
  repairing,
  signIn,
  recipe,
}: {
  home: string;
  failing: readonly string[];
  openSteps: readonly HandStep[];
  repairing: ReadonlyMap<string, string>;
  signIn: MonitorReading;
  recipe: RecipeStorePorts;
}): Promise<ReadonlyMap<string, RowFate>> {
  const held = await failureHolds({ home, recipe });
  const { fleetPresses, pending, signedIn } = await signInCarried({ home, recipe, signIn });
  const yours = yourSteps({
    openSteps,
    plans: await readPlanEmails({ home }),
    rows: failing.map((recipeId) => ({
      holdFinding: held.get(recipeId),
      recipeId,
      repairRow: repairing.get(recipeId),
      signInHost: pending.get(recipeId),
    })),
  });
  return rowFatesOf({ failing, fleetPresses, held: new Set(held.keys()), repairing, signedIn, yours });
}

/**
 * The rows a failure hold pauses, each with the board finding it pauses on, read in the LIFTED view `run-due` fires
 * from: a hold whose finding has settled no longer pauses its row, so the note never calls a row paused that ran
 * since. A roster that will not read pauses none here — every failing row then says its next slot runs it, which the
 * hold would contradict only in wording, never in action.
 *
 * @param home the Slopweaver home
 * @param recipe the recipe registers, of which the definitions and the retirements are read
 * @returns the finding slug, by held recipe id
 */
export async function failureHolds({
  home,
  recipe,
}: {
  home: string;
  recipe: Pick<RecipeStorePorts, "definitions" | "retirements">;
}): Promise<ReadonlyMap<string, string>> {
  const holds = new Map<string, string>();
  const roster = await loadLiftedRecipeDefinitions({
    definitions: recipe.definitions,
    home,
    retirements: recipe.retirements,
  });
  if (roster.isErr()) {
    return holds;
  }
  for (const definition of roster.value.definitions) {
    const hold = definition.hold;
    if (hold?.finding !== undefined && holdStands({ hold })) {
      holds.set(definition.recipeId, hold.finding);
    }
  }
  return holds;
}

/**
 * Which failing rows' sign-in cards `resync-signed-out` carries this pass: those still waiting on the owner's sign-in, and
 * those whose card the owner pressed Done on, and those whose Datadog or GitHub wall the fleet presses itself.
 *
 * Keyed off that monitor's own reading rather than the register, so the line never names a sign-in the pass did not
 * carry: a row it could not read is simply not a sign-in here.
 *
 * @param home the Slopweaver home, for each row's newest attempt
 * @param signIn `resync-signed-out`'s reading this pass
 * @param recipe the recipe registers, of which the resync records and the definitions are read
 * @returns the host each carried row stopped at, by recipe id, split on whether the owner pressed Done or the fleet presses
 */
async function signInCarried({
  home,
  signIn,
  recipe,
}: {
  home: string;
  signIn: MonitorReading;
  recipe: RecipeStorePorts;
}): Promise<{
  pending: ReadonlyMap<string, string>;
  signedIn: ReadonlyMap<string, string>;
  fleetPresses: FleetPresses;
}> {
  if (signIn.state !== "firing") {
    return { fleetPresses: new Map(), pending: new Map(), signedIn: new Map() };
  }
  const carried = new Set(signIn.subjects.map((subject) => subject.id));
  // A hold the fleet presses through is not the owner's Done, so it is read first and never counted as one.
  const pressedBy = new Map(
    signIn.subjects.flatMap((subject) =>
      subject.fleetPresses === undefined ? [] : [[subject.id, subject.fleetPresses] as const],
    ),
  );
  const done = new Set(
    signIn.subjects
      .filter((subject) => subject.delivery?.kind === "hold" && subject.fleetPresses === undefined)
      .map((subject) => subject.id),
  );
  const { states } = await readActiveResyncStates({
    definitions: recipe.definitions,
    home,
    resyncState: recipe.resyncState,
  });
  const pending = new Map<string, string>();
  const signedIn = new Map<string, string>();
  const fleetPresses = new Map<string, FleetPress>();
  for (const row of signInWallRows({ states: [...states.values()] })) {
    const host = hostOf({ origin: row.origin });
    const provider = pressedBy.get(host);
    if (provider !== undefined) {
      fleetPresses.set(row.recipeId, { host, provider });
    } else if (done.has(host)) {
      signedIn.set(row.recipeId, host);
    } else if (carried.has(host)) {
      pending.set(row.recipeId, host);
    }
  }
  return { fleetPresses, pending, signedIn };
}
