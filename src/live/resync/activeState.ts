/**
 * The remembered resync states of rows that still EXIST — what a monitor judges, rather than every state record ever
 * written.
 *
 * A row the registrar delists, or the owner retires, loses its definition, never its resync record, so its last
 * attempt stays in the store forever. Read whole, that attempt kept feeding a card: a retired scheduled sync's walled
 * attempts raised the same sign-in card (`mon-signin-go-xero-com`) over and over.
 * A wall on a row nothing schedules any more will never be met again, so it is not the owner's to clear.
 *
 * The criterion is LIFECYCLE, not due-ness: a disabled or held row still exists, and its unresolved wall stays. And it
 * fails OPEN: every state is kept when the definitions register cannot be read, or when ANY definition would not
 * parse — a rejected row may name any recipe, so no row can be proven absent past it. An EMPTY definitions register is
 * the store's authoritative answer (the retired directory was imported into it once), so it keeps nothing.
 */
import type { RecipeDefinition } from "../automation/definition.js";
import type { RecipeDefinitionPort } from "../automation/definitionPort.js";
import { loadRecipeDefinitions } from "../automation/definitionStore.js";
import type { ResyncState, ResyncStateReadError } from "./outcome.js";
import { readAllResyncState } from "./outcomeStore.js";
import type { ResyncStatePort } from "./resyncStatePort.js";

/**
 * Whether a recipe's row still exists, by the definitions one read found.
 *
 * @param recipeId the row a state file or slot attempt names
 * @param definitions every definition that parsed — matched by its embedded id, so a misnamed file still counts
 * @param rejectedFiles the file names that would not parse; any one keeps every row, since it may name any of them
 * @param directoryUnreadable whether the directory itself is absent or would not list, which keeps every row
 * @returns true when the row is defined, or when the read cannot prove it is not
 */
export function isLiveRecipe({
  recipeId,
  definitions,
  rejectedFiles,
  directoryUnreadable,
}: {
  readonly recipeId: string;
  readonly definitions: readonly RecipeDefinition[];
  readonly rejectedFiles: readonly string[];
  readonly directoryUnreadable: boolean;
}): boolean {
  if (directoryUnreadable || rejectedFiles.length > 0) {
    return true;
  }
  return definitions.some((definition) => definition.recipeId === recipeId);
}

/** One read of the live rows' states, and every reason part of it could not be trusted. */
export interface ActiveResyncStateRead {
  readonly states: ReadonlyMap<string, ResyncState>;
  readonly corrupt: readonly ResyncStateReadError[];
  /** Why every state was kept — the definitions would not read, or one would not parse; `null` otherwise. */
  readonly definitionProblem: string | null;
  /** Whether a recipe's row still exists, by this same read — for a caller judging slot attempts too. */
  readonly isLive: (input: { readonly recipeId: string }) => boolean;
}

/**
 * Read every resync state whose row still exists.
 *
 * @param home the state home whose store is read
 * @param resyncState the resync-state register
 * @param definitions the recipe definitions register
 * @returns the live rows' states, the unreadable records (or the whole register), and the definitions read's problem
 */
export async function readActiveResyncStates({
  home,
  resyncState,
  definitions,
}: {
  readonly home: string;
  readonly resyncState: ResyncStatePort;
  readonly definitions: RecipeDefinitionPort;
}): Promise<ActiveResyncStateRead> {
  const { states, corrupt } = await readAllResyncState({ home, resyncState });
  // The STORED view: membership is all this reads, and no failure hold needs lifting to answer it.
  const roster = await loadRecipeDefinitions({ board: null, definitions, home });
  const directoryError = roster.isErr() ? roster.error.message : null;
  const known = roster.isOk() ? roster.value : { definitions: [], rejected: [] };
  const rejectedFiles = known.rejected.map((entry) => entry.file);
  const isLive = ({ recipeId }: { readonly recipeId: string }): boolean =>
    isLiveRecipe({
      definitions: known.definitions,
      directoryUnreadable: directoryError !== null,
      recipeId,
      rejectedFiles,
    });
  const live = new Map([...states].filter(([recipeId]) => isLive({ recipeId })));
  return {
    corrupt,
    definitionProblem: definitionProblemOf({ directoryError, rejectedFiles }),
    isLive,
    states: live,
  };
}

/**
 * Why the read could not tell a retired row from a live one, or `null` when it could.
 *
 * @param directoryError why the definitions register would not read, or `null`
 * @param rejectedFiles the definitions that would not parse
 * @returns the one line a monitor names as its blind spot
 */
function definitionProblemOf({
  directoryError,
  rejectedFiles,
}: {
  readonly directoryError: string | null;
  readonly rejectedFiles: readonly string[];
}): string | null {
  if (directoryError !== null) {
    return directoryError;
  }
  if (rejectedFiles.length === 0) {
    return null;
  }
  return `the recipe definition file(s) ${rejectedFiles.join(", ")} would not parse and may name any row`;
}
