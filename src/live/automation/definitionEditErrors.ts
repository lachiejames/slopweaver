/**
 * Every way one edit of a recipe definition row is refused before anything is written, and the factory that builds
 * each. The edit itself is `./definitionEdit.ts`; the verb that reads, plans and writes it is
 * `../../cli/commands/automation/edit.ts`. A caller branches on `code` and displays `message`, and every message says
 * nothing was written, because nothing was.
 */

/** A `--set`/`--unset` spec that names no field, or a `--set` value that is not JSON. */
interface EditSpecInvalidError {
  readonly code: "EDIT_SPEC_INVALID";
  readonly message: string;
  readonly spec: string;
}

/** The field is written by another verb or flag, which carries the anchoring this edit would skip. */
interface EditFieldProtectedError {
  readonly code: "FIELD_PROTECTED";
  readonly message: string;
  readonly field: string;
}

/** A path runs through a value that is not a JSON object, or an `--unset` names a field the row does not carry. */
interface EditPathUnwritableError {
  readonly code: "PATH_UNWRITABLE";
  readonly message: string;
  readonly path: string;
}

/** A generic edit would lift, place-as-lifted or drop a hold, which only `--clear-hold` on an anchored word may do. */
interface EditHoldGuardedError {
  readonly code: "HOLD_GUARDED";
  readonly message: string;
  readonly field: string;
}

/** `--clear-hold` on a row with no hold, or one already lifted. */
interface EditHoldNotClearableError {
  readonly code: "HOLD_NOT_CLEARABLE";
  readonly message: string;
}

/** `--approve-channel` for a channel the row already carries an approval for, or a `channelApprovals` not a list. */
interface EditApprovalRefusedError {
  readonly code: "APPROVAL_REFUSED";
  readonly message: string;
  readonly channel: string;
}

/** The row read is not a JSON object, so there is nothing to edit field by field. */
interface EditRowNotObjectError {
  readonly code: "ROW_NOT_OBJECT";
  readonly message: string;
}

/** The edited document is one this build's own reader refuses — the same parse the store's import and port run. */
interface EditDefinitionInvalidError {
  readonly code: "DEFINITION_INVALID";
  readonly message: string;
  /** The reader's own lines, each opening with the field it is about. */
  readonly issues: readonly string[];
}

/** Every reason an edit is refused before the store is written. */
export type DefinitionEditError =
  | EditSpecInvalidError
  | EditFieldProtectedError
  | EditPathUnwritableError
  | EditHoldGuardedError
  | EditHoldNotClearableError
  | EditApprovalRefusedError
  | EditRowNotObjectError
  | EditDefinitionInvalidError;

/** The tail every refusal ends in. */
const NOTHING_WRITTEN = "nothing was written";

/** The one factory for every {@link DefinitionEditError}. */
export const DefinitionEditErrors = {
  approvalRefused: ({ channel, why }: { channel: string; why: string }): EditApprovalRefusedError => ({
    channel,
    code: "APPROVAL_REFUSED",
    message: `--approve-channel ${channel}: ${why}; ${NOTHING_WRITTEN}`,
  }),
  definitionInvalid: ({
    recipeId,
    issues,
  }: {
    recipeId: string;
    issues: readonly string[];
  }): EditDefinitionInvalidError => ({
    code: "DEFINITION_INVALID",
    issues,
    message: `the edit leaves recipe '${recipeId}' a definition this build refuses — ${issues.join("; ")}; ${NOTHING_WRITTEN}`,
  }),
  fieldProtected: ({ field, route }: { field: string; route: string }): EditFieldProtectedError => ({
    code: "FIELD_PROTECTED",
    field,
    message: `\`${field}\` is not written by a generic edit: ${route}; ${NOTHING_WRITTEN}`,
  }),
  holdGuarded: ({ field, why }: { field: string; why: string }): EditHoldGuardedError => ({
    code: "HOLD_GUARDED",
    field,
    message:
      `\`${field}\` ${why} — a standing hold is lifted only by \`--clear-hold\` with the anchor of the owner's word, ` +
      `and a failure hold's finding is the store's; ${NOTHING_WRITTEN}`,
  }),
  holdNotClearable: ({ recipeId, why }: { recipeId: string; why: string }): EditHoldNotClearableError => ({
    code: "HOLD_NOT_CLEARABLE",
    message: `--clear-hold: recipe '${recipeId}' ${why}; ${NOTHING_WRITTEN}`,
  }),
  pathUnwritable: ({ path, why }: { path: string; why: string }): EditPathUnwritableError => ({
    code: "PATH_UNWRITABLE",
    message: `\`${path}\` ${why}; ${NOTHING_WRITTEN}`,
    path,
  }),
  rowNotObject: ({ recipeId }: { recipeId: string }): EditRowNotObjectError => ({
    code: "ROW_NOT_OBJECT",
    message: `recipe '${recipeId}''s stored row is not a JSON object, so no field of it can be edited; ${NOTHING_WRITTEN}`,
  }),
  specInvalid: ({ spec, why }: { spec: string; why: string }): EditSpecInvalidError => ({
    code: "EDIT_SPEC_INVALID",
    message: `\`${spec}\` ${why}; ${NOTHING_WRITTEN}`,
    spec,
  }),
} as const;
