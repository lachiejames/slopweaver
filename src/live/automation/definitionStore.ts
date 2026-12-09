/**
 * Reading the recipe definitions out of the store's `recipe-definitions` register (`./definitionPort.ts`) into the
 * roster every dispatcher and reader judges — the effectful shell around `./definition.ts`'s pure parse.
 *
 * Two properties are the point of this module rather than incidental to it:
 *
 * - **An empty register is an empty roster, never a failure.** A fresh installation has registered no recurring
 *   jobs, and that is the ordinary state rather than a fault. A store that cannot be READ is the opposite: it is
 *   the port's typed refusal, never an empty roster, because a reader judging which rows exist must not read an
 *   outage as "nothing is scheduled".
 * - **One bad row does not sink the batch.** A definition that names a retired kind, or that somebody hand-edited
 *   into a shape this build refuses, is reported as its own problem while every other recipe still runs. The
 *   alternative — one malformed row silencing the whole schedule — is exactly the failure mode a definition
 *   store outside code review has to be built against, because nothing gates what lands here.
 */
import { err, ok, type Result } from "../../lib/result.js";
import { RecipeDefinitionErrors, type RecipeDefinition } from "./definition.js";
import type { RecipeDefinitionPort, RejectedRecipeDefinition } from "./definitionPort.js";
import type { RecipeError } from "./errors.js";
import { type RecipeBoard, recipeBoardOf, withFindingState } from "./failureHoldStore.js";
import {
  type AutomationRetirementRead,
  type AutomationRetirementStoreError,
  readAutomationRetirements,
  retiredRecipeIds,
} from "./retirementStore.js";
import type { RetirementPort } from "./retirementPort.js";

export type { RejectedRecipeDefinition } from "./definitionPort.js";

/** Everything one read of the definitions register found — the runnable rows, and the ones that were not. */
export interface RecipeDefinitionRoster {
  readonly definitions: readonly RecipeDefinition[];
  readonly rejected: readonly RejectedRecipeDefinition[];
  /**
   * Where each entry of {@link RecipeDefinitionRoster.definitions} sits, index-aligned, spelled as the file it used to
   * be: `<recipeId>.json`.
   *
   * The register is keyed by recipe id, so a row can no longer sit under another row's name — the misnamed copy a
   * Codex pass once left in `zz-copy.json` cannot survive the import, which refuses it. The list is kept, and
   * required, because the planners that judge a row's ADDRESS (`../resync/registrationPlan.ts`, `./rowSwitch.ts`,
   * `./retirement.ts`) still ask it, and a missing list would read as "no row is misnamed" — the fail-open answer.
   */
  readonly definitionFiles: readonly string[];
  /** When each entry of {@link RecipeDefinitionRoster.definitions} was created and last written, index-aligned. */
  readonly rowDates: readonly RecipeDefinitionRowDates[];
}

/** When one definition row was created and last written — for an imported row, both its retired file's mtime. */
export interface RecipeDefinitionRowDates {
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * Load every recipe definition in the register, keeping the readable ones and reporting the rest.
 *
 * `board` is REQUIRED so every caller chooses its view. The LIFTED view (a board) reads each failure hold's
 * finding and carries what it says, so a row whose fix landed is due again — the view anything deciding
 * whether to FIRE a row takes. The STORED view (`null`) reads the rows as written, where every failure hold
 * stands — the view anything that WRITES a definition back takes, since a derived field must never reach a
 * row. Taking the wrong one errs toward holding.
 *
 * @param definitions the definitions register's port
 * @param home the state home whose store is read
 * @param board where a failure hold's finding is read for the lifted view, or `null` for the stored view
 * @returns the runnable definitions and, separately, every row that could not become one — or the store's refusal
 */
export async function loadRecipeDefinitions({
  definitions,
  home,
  board,
}: {
  readonly definitions: RecipeDefinitionPort;
  readonly home: string;
  readonly board: RecipeBoard | null;
}): Promise<Result<RecipeDefinitionRoster, RecipeError>> {
  const listed = await definitions.list({ home });
  if (listed.isErr()) {
    return err(listed.error);
  }
  return ok({
    definitionFiles: listed.value.definitions.map((row) => `${row.definition.recipeId}.json`),
    definitions: listed.value.definitions.map((row) => inView({ board, definition: row.definition })),
    rejected: listed.value.rejected,
    rowDates: listed.value.definitions.map((row) => ({ createdAt: row.createdAt, updatedAt: row.updatedAt })),
  });
}

/** One parsed row in the caller's view: as stored with no board, its hold's finding read against one otherwise. */
function inView({ board, definition }: { board: RecipeBoard | null; definition: RecipeDefinition }): RecipeDefinition {
  if (board === null) {
    return definition;
  }
  return withFindingState({ board, definition });
}

/**
 * Take every row this install retired out of a roster, as a REJECTED row rather than a runnable one.
 *
 * `automation retire` writes the registry before it removes the row, so a crash or a failed removal between the two
 * leaves a retired row standing. Rejected, it can never fire and prints loudly until a repeat `automation retire`
 * removes it. A registry that will not read rejects EVERY row: "nothing retired" would fire them all.
 *
 * @param roster the roster as the register read
 * @param retirements the retirement registry as read
 * @returns the roster without a retired row among its runnable definitions
 */
export function withoutRetiredRows({
  roster,
  retirements,
}: {
  readonly roster: RecipeDefinitionRoster;
  readonly retirements: Result<AutomationRetirementRead, AutomationRetirementStoreError>;
}): RecipeDefinitionRoster {
  if (retirements.isErr()) {
    const issue = `(root): not fired — ${retirements.error.message}`;
    return {
      ...roster,
      definitionFiles: [],
      definitions: [],
      rejected: [
        ...roster.rejected,
        ...roster.definitionFiles.map((file) => ({
          error: RecipeDefinitionErrors.malformed({ issues: [issue] }),
          file,
        })),
      ],
      rowDates: [],
    };
  }
  const retired = retiredRecipeIds({ retirements: retirements.value.retirements });
  const kept = roster.definitions.flatMap((definition, index) =>
    retired.has(definition.recipeId)
      ? []
      : [{ dates: roster.rowDates[index]!, definition, file: roster.definitionFiles[index]! }],
  );
  const residue = roster.definitions.flatMap((definition, index) => {
    if (!retired.has(definition.recipeId)) {
      return [];
    }
    const issue =
      `(root): ${definition.recipeId} is retired on this install, so this row is never fired — ` +
      `\`slopweaver automation retire ${definition.recipeId}\` again removes it`;
    return [{ error: RecipeDefinitionErrors.malformed({ issues: [issue] }), file: roster.definitionFiles[index]! }];
  });
  return {
    definitionFiles: kept.map((entry) => entry.file),
    definitions: kept.map((entry) => entry.definition),
    rejected: [...roster.rejected, ...residue],
    rowDates: kept.map((entry) => entry.dates),
  };
}

/**
 * The LIFTED view of one home's definitions: every failure hold read against that home's board, and every row the
 * install retired taken out — the view anything deciding whether to FIRE a row takes.
 *
 * @param home the state home whose store, board and retirement registry are read
 * @param definitions the definitions register's port
 * @param retirements the retirement registry's port
 * @returns the runnable definitions and, separately, every row that could not become one — or the store's refusal
 */
export async function loadLiftedRecipeDefinitions({
  home,
  definitions,
  retirements,
}: {
  readonly home: string;
  readonly definitions: RecipeDefinitionPort;
  readonly retirements: RetirementPort;
}): Promise<Result<RecipeDefinitionRoster, RecipeError>> {
  const roster = await loadRecipeDefinitions({ board: recipeBoardOf({ home }), definitions, home });
  if (roster.isErr()) {
    return err(roster.error);
  }
  return ok(
    withoutRetiredRows({ retirements: await readAutomationRetirements({ home, retirements }), roster: roster.value }),
  );
}
