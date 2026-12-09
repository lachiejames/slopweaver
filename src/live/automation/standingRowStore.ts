/**
 * Writing a standing row into the definitions register (`./definitionPort.ts`) — the effectful half of
 * `./declaredStandingRows.ts`. It is handed the declared rows and never reads the team registry itself.
 *
 * ## Two actions: create what is nowhere, bring forward the build's own untouched write
 *
 * There is no general update path, no retire path and no ownership record here, and their absence is the
 * design rather than a stage it has not reached. `live/resync/registrationStore.ts` needs all three because
 * its roster is open and it rewrites rows; each of those paths had to be taught, by a separate Codex pass,
 * not to overwrite somebody's row. This registrar CREATES a row nobody holds (insert-if-absent, so a row landing
 * since the read is refused rather than overwritten), and rewrites an occupied one only when the document standing
 * there is EXACTLY a definition an earlier build declared (`StandingRow.supersedes`) — the one occupant provably
 * its own. A declaration that changes cadence would otherwise never reach an install that already holds the old row:
 * `worktree-prune` read `0 4 * * *` on the install its hourly declaration was written for.
 *
 * The comparison is made against the row as read at the moment of writing, never the planner's parse, and the
 * rewrite is ONE compare-and-set on the revision that read returned, so an edit landing between `automation due`
 * and this write — or between this read and its write — is seen and left alone, never retried over.
 *
 * ## A row this build's own reader refuses is never written
 *
 * Both writes first parse the declared row with `./definition.ts`'s `parseRecipeDefinition`, the reader every
 * verb uses, and refuse one it rejects: a kind this build does not register, an effect past its kind, a
 * malformed shape. Writing it would make the store unreadable to every reader, this build's included.
 * What this cannot stop is an OLDER build reading a row a newer one wrote, correctly: that is the stale-seat
 * class `src/cli/staleSeat.ts` documents, and the reader's own `UNKNOWN_KIND` message names it.
 */
import { err, ok, type Result } from "../../lib/result.js";
import { safeJsonParse, safeJsonStringify } from "../../lib/safeJson.js";
import { parseRecipeDefinition } from "./definition.js";
import type { RecipeDefinitionPort } from "./definitionPort.js";
import type { RecipeError } from "./errors.js";
import { definitionRowLabel } from "./failureHoldStore.js";
import type { StandingRow } from "./standingRow.js";
import { holdsEarlierShape, splitStoreOverlay } from "./standingRowSupersession.js";

/**
 * What one row's write did, or why it was left alone.
 *
 * @internal — a field type on {@link StandingRowWriteReport}; nothing outside this file names it.
 */
export type StandingRowOutcome =
  /** The register held no such row and it was created. */
  | { readonly kind: "created"; readonly recipeId: string; readonly path: string }
  /** The register held an earlier build's untouched row, and this build's declaration replaced it. */
  | { readonly kind: "brought-forward"; readonly recipeId: string; readonly path: string }
  /** The row was already in the store — nothing to do, and nothing to report as a defect. */
  | { readonly kind: "present"; readonly recipeId: string }
  /** Something stands in the row that this verb will not write over, and what it is. */
  | { readonly kind: "refused"; readonly recipeId: string; readonly reason: string };

/** What one whole pass did. */
export interface StandingRowWriteReport {
  readonly outcomes: readonly StandingRowOutcome[];
  /** Whether the pass only reported what it would have done. */
  readonly dryRun: boolean;
}

/**
 * The document one declared row is written as, or its refusal when THIS build's own reader would reject it.
 *
 * A row is written into the one store every seat on the machine reads, so a definition this build cannot parse
 * would be written by the verb whose whole job is to make the set readable. Checked before the register is touched,
 * dry run included, so the report says it first. The JSON round trip is what is parsed and what is written, so the
 * check and the row cannot differ (an object's `toJSON` could otherwise write what the parse never saw).
 *
 * @param row the declared row
 * @param failureHold a failure hold the store placed on the row being replaced, carried onto the new document
 * @returns the document to write, or the refused outcome naming the parse failure
 */
function admittedDocument({
  row,
  failureHold,
}: {
  readonly row: StandingRow;
  readonly failureHold: unknown;
}): Result<unknown, StandingRowOutcome> {
  const recipeId = row.definition.recipeId;
  const label = `standing row ${recipeId}`;
  const value = failureHold === undefined ? row.definition : { ...row.definition, hold: failureHold };
  const document: unknown = safeJsonParse({ label, text: safeJsonStringify({ label, value }) });
  const parsed = parseRecipeDefinition({ value: document });
  if (parsed.isOk()) {
    return ok(document);
  }
  return err({
    kind: "refused",
    reason: `this build's own reader refuses the declared row, so it is not written — ${parsed.error.message}`,
    recipeId,
  });
}

/**
 * Write every declared row the store does not hold, bring forward every one it holds in an earlier build's
 * untouched shape, and leave everything else exactly as it is.
 *
 * @param rows the rows this build requires
 * @param absentIds the recipe ids a read of the store found nowhere — the only ids this pass may create
 * @param supersededIds the recipe ids a read of the store found in a superseded shape — the only ids this pass may
 *   rewrite, and only after its own re-read still finds that shape
 * @param ambiguousIds the recipe ids with a superseded shape the read could not place cleanly — refused, never written
 * @param definitions the definitions register's port
 * @param home the state home whose store is written
 * @param dryRun report what would be written and write nothing
 * @returns one outcome per declared row, or the one reason the pass could not run at all
 */
export async function writeStandingRows({
  rows,
  absentIds,
  supersededIds,
  ambiguousIds,
  definitions,
  home,
  dryRun,
}: {
  readonly rows: readonly StandingRow[];
  readonly absentIds: readonly string[];
  readonly supersededIds: readonly string[];
  readonly ambiguousIds: readonly string[];
  readonly definitions: RecipeDefinitionPort;
  readonly home: string;
  readonly dryRun: boolean;
}): Promise<Result<StandingRowWriteReport, RecipeError>> {
  const outcomes: StandingRowOutcome[] = [];
  for (const row of rows) {
    const recipeId = row.definition.recipeId;
    if (ambiguousIds.includes(recipeId)) {
      outcomes.push({
        kind: "refused",
        reason:
          "an earlier build's row stands beside another copy of this id, or under another row's name — " +
          `left as it is; remove every copy but \`${recipeId}\``,
        recipeId,
      });
      continue;
    }
    if (supersededIds.includes(recipeId)) {
      const brought = await bringForward({ definitions, dryRun, home, row });
      if (brought.isErr()) {
        return err(brought.error);
      }
      outcomes.push(brought.value);
      continue;
    }
    if (!absentIds.includes(recipeId)) {
      outcomes.push({ kind: "present", recipeId });
      continue;
    }
    const created = await writeOne({ definitions, dryRun, home, row });
    if (created.isErr()) {
      return err(created.error);
    }
    outcomes.push(created.value);
  }
  return ok({ dryRun, outcomes });
}

/**
 * Create one absent row, after checking the register really holds none.
 *
 * @param row the declared row
 * @param definitions the definitions register's port
 * @param home the state home
 * @param dryRun report what would be written and write nothing
 * @returns what happened to that row, or the store's refusal
 */
async function writeOne({
  row,
  definitions,
  home,
  dryRun,
}: {
  readonly row: StandingRow;
  readonly definitions: RecipeDefinitionPort;
  readonly home: string;
  readonly dryRun: boolean;
}): Promise<Result<StandingRowOutcome, RecipeError>> {
  const recipeId = row.definition.recipeId;
  const path = definitionRowLabel({ recipeId });
  const admitted = admittedDocument({ failureHold: undefined, row });
  if (admitted.isErr()) {
    return ok(admitted.error);
  }
  const occupant = await definitions.get({ home, recipeId });
  if (occupant.isErr()) {
    return err(occupant.error);
  }
  if (occupant.value !== undefined) {
    return ok({
      kind: "refused",
      reason:
        `the read of the store found no row \`${recipeId}\` and one stands at ${path} now — ` +
        "left as it is, because a row this verb did not see is somebody's work",
      recipeId,
    });
  }
  if (dryRun) {
    return ok({ kind: "created", path, recipeId });
  }
  const created = await definitions.create({ document: admitted.value, home, recipeId });
  if (created.isErr()) {
    return created.error.code === "RECIPE_DEFINITION_ALREADY_EXISTS"
      ? ok({ kind: "refused", reason: `a row landed at ${path} under this write — left as it is`, recipeId })
      : err(created.error);
  }
  return ok({ kind: "created", path, recipeId });
}

/**
 * Replace one row an earlier build wrote with this build's declaration, after re-reading it.
 *
 * @param row the declared row
 * @param definitions the definitions register's port
 * @param home the state home
 * @param dryRun report what would be written and write nothing
 * @returns what happened to that row, or the store's refusal
 */
async function bringForward({
  row,
  definitions,
  home,
  dryRun,
}: {
  readonly row: StandingRow;
  readonly definitions: RecipeDefinitionPort;
  readonly home: string;
  readonly dryRun: boolean;
}): Promise<Result<StandingRowOutcome, RecipeError>> {
  const recipeId = row.definition.recipeId;
  const path = definitionRowLabel({ recipeId });
  const occupant = await definitions.get({ home, recipeId });
  if (occupant.isErr()) {
    return err(occupant.error);
  }
  const { supersedes = [] } = row;
  if (occupant.value === undefined || !holdsEarlierShape({ stored: occupant.value.document, supersedes })) {
    return ok({
      kind: "refused",
      reason:
        `the read of the store found an earlier build's \`${recipeId}\` and ${path} no longer holds exactly that — ` +
        "left as it is, because a row edited since is somebody's work",
      recipeId,
    });
  }
  const admitted = admittedDocument({
    failureHold: splitStoreOverlay({ stored: occupant.value.document }).failureHold,
    row,
  });
  if (admitted.isErr()) {
    return ok(admitted.error);
  }
  if (dryRun) {
    return ok({ kind: "brought-forward", path, recipeId });
  }
  const replaced = await definitions.replace({
    document: admitted.value,
    expectedRevision: occupant.value.revision,
    home,
    recipeId,
  });
  if (replaced.isErr()) {
    return replaced.error.code === "RECIPE_DEFINITION_REVISION_CONFLICT"
      ? ok({ kind: "refused", reason: `${path} moved under this write — left as it is`, recipeId })
      : err(replaced.error);
  }
  return ok({ kind: "brought-forward", path, recipeId });
}

/**
 * One pass as the lines a reader sees.
 *
 * @param report what the pass did
 * @returns the lines to print, ending in the tally
 */
export function standingRowLines({ report }: { readonly report: StandingRowWriteReport }): readonly string[] {
  const verb = report.dryRun ? "would write" : "wrote";
  const lines = report.outcomes.map((outcome) => {
    if (outcome.kind === "created") {
      return `${verb} ${outcome.recipeId} · ${outcome.path}`;
    }
    if (outcome.kind === "brought-forward") {
      return `${verb} ${outcome.recipeId} · ${outcome.path} · over an earlier build's untouched row`;
    }
    if (outcome.kind === "present") {
      return `-- ${outcome.recipeId} · already in the store`;
    }
    return `!! ${outcome.recipeId} · ${outcome.reason}`;
  });
  const created = report.outcomes.filter(
    (outcome) => outcome.kind === "created" || outcome.kind === "brought-forward",
  ).length;
  const refused = report.outcomes.filter((outcome) => outcome.kind === "refused").length;
  const tally =
    `automation register-standing · ${String(created)} ${report.dryRun ? "to write" : "written"} · ` +
    `${String(refused)} refused · ${String(report.outcomes.length)} row(s) declared`;
  return [...lines, tally];
}
