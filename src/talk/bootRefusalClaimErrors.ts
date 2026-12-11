/**
 * Every way the boot-refusal wake's claim register fails (`./bootRefusalClaimStore.ts`): this domain's own union, never
 * the store's, so a courier pass branches on a code it owns (`.claude/rules/error-handling.md`).
 */

/** The store could not be selected, reached or queried. */
export interface BootRefusalClaimStoreUnavailableError {
  readonly code: "BOOT_REFUSAL_CLAIM_STORE_UNAVAILABLE";
  readonly message: string;
}

/** Another pass moved or removed the claim first. */
export interface BootRefusalClaimRevisionConflictError {
  readonly code: "BOOT_REFUSAL_CLAIM_REVISION_CONFLICT";
  readonly message: string;
  readonly cardId: string;
}

/** A claim on this card is already held. */
export interface BootRefusalClaimAlreadyExistsError {
  readonly code: "BOOT_REFUSAL_CLAIM_ALREADY_EXISTS";
  readonly message: string;
  readonly cardId: string;
}

/** A stored claim this build cannot read, or a key no claim can carry. */
export interface BootRefusalClaimInvalidError {
  readonly code: "BOOT_REFUSAL_CLAIM_INVALID";
  readonly message: string;
  readonly cardId: string;
}

/** The retired claims directory, or one entry in it, would not read, so nothing was imported. */
export interface BootRefusalClaimImportUnreadableError {
  readonly code: "BOOT_REFUSAL_CLAIM_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** Every failure of the claim register. */
export type BootRefusalClaimError =
  | BootRefusalClaimStoreUnavailableError
  | BootRefusalClaimRevisionConflictError
  | BootRefusalClaimAlreadyExistsError
  | BootRefusalClaimInvalidError
  | BootRefusalClaimImportUnreadableError;

/** The one place each failure is built. */
export const BootRefusalClaimErrors = {
  alreadyExists: ({ key }: { key: string }): BootRefusalClaimAlreadyExistsError => ({
    cardId: key,
    code: "BOOT_REFUSAL_CLAIM_ALREADY_EXISTS",
    message: `a boot-refusal wake for ${key} is already claimed`,
  }),
  importUnreadable: ({
    source,
    detail,
  }: {
    source: string;
    detail: string;
  }): BootRefusalClaimImportUnreadableError => ({
    code: "BOOT_REFUSAL_CLAIM_IMPORT_UNREADABLE",
    message: `the retired boot-refusal claims at ${source} would not read, so none was imported: ${detail}`,
    source,
  }),
  invalid: ({ key, detail }: { key: string; detail: string }): BootRefusalClaimInvalidError => ({
    cardId: key,
    code: "BOOT_REFUSAL_CLAIM_INVALID",
    message: `the stored boot-refusal claim ${key} is not one this build can read (${detail}), so no wake was typed`,
  }),
  revisionConflict: ({ key }: { key: string }): BootRefusalClaimRevisionConflictError => ({
    cardId: key,
    code: "BOOT_REFUSAL_CLAIM_REVISION_CONFLICT",
    message: `another pass changed or removed the boot-refusal claim on ${key} first, so this one changed nothing`,
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): BootRefusalClaimStoreUnavailableError => ({
    code: "BOOT_REFUSAL_CLAIM_STORE_UNAVAILABLE",
    message: `the store could not ${doing} (boot-refusal claims), so no wake was typed: ${reason}`,
  }),
} as const;
