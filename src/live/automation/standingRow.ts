/**
 * The contract one standing row carries, apart from either roster that declares one: the generic rows every
 * install receives (`./standingRows.ts`) and the per-repository rows an install registers
 * (`./teamStandingRows.ts`). `./declaredStandingRows.ts` composes the two.
 */
import type { Workspace } from "../../handover/workspace.js";
import type { RecipeDefinition } from "./definition.js";

/** One row an install is required to carry, and why a reader should care that it is gone. */
export interface StandingRow {
  /** The row exactly as it should stand in the store. */
  readonly definition: RecipeDefinition;
  /**
   * Every definition an earlier build declared for this recipe id, exactly as that build wrote it.
   *
   * A stored row equal to one of these is still a build's own untouched write, so `automation register-standing`
   * brings it forward to {@link StandingRow.definition}. A row equal to none of them is somebody's edit — a
   * pause, a hold, a changed argv — and stays exactly as it is. Omitted while a declaration has never changed.
   */
  readonly supersedes?: readonly RecipeDefinition[];
  /** What stops happening when this row is absent, in the words a reader needs to judge the gap. */
  readonly why: string;
}

/**
 * A roster's rows with the workspace their work is for stated on each — `self` for the fleet's own rows, `team` for a
 * team repository's — and each row's shapes from before a build stated one kept as earlier shapes, so an install's
 * untouched row is brought forward by `register-standing` and a paused, held or edited one stays exactly as it is.
 *
 * Each earlier shape is kept twice, unplaced and placed: a row an earlier build wrote before rows stated a workspace
 * is the first, and one this build wrote before the row's shape changed again is the second, and either is
 * `register-standing`'s own untouched write.
 *
 * A row whose declaration already states a workspace keeps it: its constructor said, and the roster's workspace never
 * overrides it. A generic row serving the owner's work or life (a meeting, a manager, a person owed a reply) states
 * `team` that way inside a roster that is otherwise the fleet's own. Its shape with no workspace is still kept as an
 * earlier shape, because every build before this one wrote it that way.
 *
 * @param rows the roster, as its constructor declared it
 * @param workspace what a row of the roster is for when its declaration states nothing
 * @returns the rows, each stating a workspace
 */
export function placedStandingRows({
  rows,
  workspace,
}: {
  readonly rows: readonly StandingRow[];
  readonly workspace: Workspace;
}): readonly StandingRow[] {
  return rows.map((row) => {
    const { workspace: declared, ...unplaced } = row.definition;
    let placed = workspace;
    if (declared !== undefined) {
      placed = declared;
    }
    const { supersedes = [] } = row;
    const placedEarlier = supersedes.map((shape) => ({ ...shape, workspace: placed }));
    return {
      ...row,
      definition: { ...unplaced, workspace: placed },
      supersedes: [unplaced, ...supersedes, ...placedEarlier],
    };
  });
}
