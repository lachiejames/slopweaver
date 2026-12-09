/**
 * The failures a recipe register in the STORE reports — an outage, a write that lost its compare-and-set, a key
 * already taken, a stored document this build cannot read, and a retired `live/recipe/` file the one-time import
 * could not read. Joined into `./errors.ts`'s `RecipeError` union and `RecipeErrors` factory, beside the failures
 * this directory authored before the move.
 *
 * Each register names its OWN codes (`RECIPE_DEFINITIONS_STORE_UNAVAILABLE`, `POSTING_REVISION_CONFLICT`, …) out of
 * one table, so a caller branches on exactly the code the spec names while every register builds its refusals
 * the same way, through {@link recipeStoreErrors}. A store outage is always a refusal: nothing here, nor any port
 * built over it, reads the retired file instead.
 */

/** Every recipe register in the store this directory owns, by the name its refusals print. */
const RECIPE_STORE_CODES = {
  "definition-runs": {
    alreadyAppended: "RUNS_REVISION_CONFLICT",
    alreadyExists: "RUNS_REVISION_CONFLICT",
    importUnreadable: "RUNS_IMPORT_UNREADABLE",
    invalid: "RUNS_INVALID",
    revisionConflict: "RUNS_REVISION_CONFLICT",
    storeUnavailable: "RUNS_STORE_UNAVAILABLE",
  },
  definitions: {
    alreadyAppended: "RECIPE_DEFINITION_ALREADY_EXISTS",
    alreadyExists: "RECIPE_DEFINITION_ALREADY_EXISTS",
    importUnreadable: "RECIPE_DEFINITIONS_IMPORT_UNREADABLE",
    invalid: "RECIPE_DEFINITION_INVALID",
    revisionConflict: "RECIPE_DEFINITION_REVISION_CONFLICT",
    storeUnavailable: "RECIPE_DEFINITIONS_STORE_UNAVAILABLE",
  },
  "failure-explanations": {
    alreadyAppended: "EXPLANATIONS_ALREADY_APPENDED",
    alreadyExists: "EXPLANATIONS_ALREADY_APPENDED",
    importUnreadable: "EXPLANATIONS_IMPORT_UNREADABLE",
    invalid: "EXPLANATIONS_INVALID",
    revisionConflict: "EXPLANATIONS_ALREADY_APPENDED",
    storeUnavailable: "EXPLANATIONS_STORE_UNAVAILABLE",
  },
  "finding-debts": {
    alreadyAppended: "FINDING_DEBT_ALREADY_EXISTS",
    alreadyExists: "FINDING_DEBT_ALREADY_EXISTS",
    importUnreadable: "FINDING_DEBT_IMPORT_UNREADABLE",
    invalid: "FINDING_DEBT_INVALID",
    revisionConflict: "FINDING_DEBT_REVISION_CONFLICT",
    storeUnavailable: "FINDING_DEBT_STORE_UNAVAILABLE",
  },
  "metrics-push": {
    alreadyAppended: "METRICS_PUSH_ALREADY_EXISTS",
    alreadyExists: "METRICS_PUSH_ALREADY_EXISTS",
    importUnreadable: "METRICS_PUSH_IMPORT_UNREADABLE",
    invalid: "METRICS_PUSH_INVALID",
    revisionConflict: "METRICS_PUSH_REVISION_CONFLICT",
    storeUnavailable: "METRICS_PUSH_STORE_UNAVAILABLE",
  },
  postings: {
    alreadyAppended: "POSTING_ALREADY_EXISTS",
    alreadyExists: "POSTING_ALREADY_EXISTS",
    importUnreadable: "POSTING_IMPORT_UNREADABLE",
    invalid: "POSTING_INVALID",
    revisionConflict: "POSTING_REVISION_CONFLICT",
    storeUnavailable: "POSTING_STORE_UNAVAILABLE",
  },
  repairs: {
    alreadyAppended: "REPAIRS_ALREADY_APPENDED",
    alreadyExists: "REPAIRS_ALREADY_APPENDED",
    importUnreadable: "REPAIRS_IMPORT_UNREADABLE",
    invalid: "REPAIRS_INVALID",
    revisionConflict: "REPAIRS_ALREADY_APPENDED",
    storeUnavailable: "REPAIRS_STORE_UNAVAILABLE",
  },
} as const;

/** One recipe register in the store, by the name its refusals print. */
export type RecipeStoreRegister = keyof typeof RECIPE_STORE_CODES;

type CodesOf<Kind extends keyof (typeof RECIPE_STORE_CODES)[RecipeStoreRegister]> =
  (typeof RECIPE_STORE_CODES)[RecipeStoreRegister][Kind];

/** The store a recipe register lives in could not be opened or queried; nothing read the retired file instead. */
interface RecipeStoreUnavailableError {
  readonly code: CodesOf<"storeUnavailable">;
  readonly message: string;
  readonly register: RecipeStoreRegister;
  readonly reason: string;
}

/** Another writer moved (or removed) the row first; the write was refused and is never retried. */
interface RecipeStoreRevisionConflictError {
  readonly code: CodesOf<"revisionConflict">;
  readonly message: string;
  readonly register: RecipeStoreRegister;
  readonly key: string;
  readonly expectedRevision: number;
}

/** A create-once write found its key already taken (or a ledger line already appended under its unique key). */
interface RecipeStoreAlreadyExistsError {
  readonly code: CodesOf<"alreadyExists">;
  readonly message: string;
  readonly register: RecipeStoreRegister;
  readonly key: string;
}

/** A stored row (or a request) this build cannot read as the register's document. */
interface RecipeStoreInvalidError {
  readonly code: CodesOf<"invalid">;
  readonly message: string;
  readonly register: RecipeStoreRegister;
  readonly key: string;
  readonly detail: string;
}

/** The retired `live/recipe/` file the one-time import consults would not read or parse; nothing was imported. */
interface RecipeStoreImportUnreadableError {
  readonly code: CodesOf<"importUnreadable">;
  readonly message: string;
  readonly register: RecipeStoreRegister;
  readonly source: string;
  readonly detail: string;
}

/** The retired definitions directory holds two files claiming one recipe id; the import picks neither. */
export interface RecipeDefinitionsImportAmbiguousError {
  readonly code: "RECIPE_DEFINITIONS_IMPORT_AMBIGUOUS";
  readonly message: string;
  readonly recipeId: string;
  readonly files: readonly string[];
}

/** The payload `datadog produce` handed over could not be read back to record it. */
export interface RecipeMetricsPushPayloadUnreadableError {
  readonly code: "METRICS_PUSH_PAYLOAD_UNREADABLE";
  readonly message: string;
  readonly path: string;
  readonly detail: string;
}

/** Every store failure a recipe register reports. */
export type RecipeStoreError =
  | RecipeDefinitionsImportAmbiguousError
  | RecipeMetricsPushPayloadUnreadableError
  | RecipeStoreAlreadyExistsError
  | RecipeStoreImportUnreadableError
  | RecipeStoreInvalidError
  | RecipeStoreRevisionConflictError
  | RecipeStoreUnavailableError;

/** The factories one register's adapter is handed — the shape `src/store/keyedRegister.ts` and its siblings take. */
export interface RecipeStoreErrorFactories {
  readonly storeUnavailable: (request: { readonly doing: string; readonly reason: string }) => RecipeStoreError;
  readonly revisionConflict: (request: {
    readonly key?: string;
    readonly expectedRevision: number;
  }) => RecipeStoreError;
  readonly alreadyExists: (request: { readonly key: string }) => RecipeStoreError;
  readonly alreadyAppended: (request: { readonly uniqueKey: string; readonly seq: number }) => RecipeStoreError;
  readonly invalid: (request: { readonly key: string; readonly detail: string }) => RecipeStoreError;
  readonly importUnreadable: (request: { readonly source: string; readonly detail: string }) => RecipeStoreError;
}

/**
 * The store-failure factories for ONE recipe register, each building that register's own code.
 *
 * @param register which register the refusal is about
 * @returns the factories, shaped for the keyed, ledger and singleton adapters alike
 */
export function recipeStoreErrors({ register }: { register: RecipeStoreRegister }): RecipeStoreErrorFactories {
  const codes = RECIPE_STORE_CODES[register];
  return {
    alreadyAppended: ({ uniqueKey, seq }) => ({
      code: codes.alreadyAppended,
      key: uniqueKey,
      message: `the recipe ${register} register already holds ${uniqueKey} (line ${String(seq)}); nothing was appended`,
      register,
    }),
    alreadyExists: ({ key }) => ({
      code: codes.alreadyExists,
      key,
      message: `the recipe ${register} register already holds ${key}; nothing was written`,
      register,
    }),
    importUnreadable: ({ source, detail }) => ({
      code: codes.importUnreadable,
      detail,
      message:
        `the retired ${source} could not be imported into the recipe ${register} register (${detail}); ` +
        "nothing was imported — repair or move the file aside, then run the verb again",
      register,
      source,
    }),
    invalid: ({ key, detail }) => ({
      code: codes.invalid,
      detail,
      key,
      message: `the recipe ${register} register's row ${key} is not one this build reads: ${detail}`,
      register,
    }),
    revisionConflict: ({ key, expectedRevision }) => {
      // A singleton register's conflict names no key: the register IS its one row.
      let named: string = register;
      if (key !== undefined) {
        named = key;
      }
      return {
        code: codes.revisionConflict,
        expectedRevision,
        key: named,
        message:
          `the recipe ${register} register's ${named} moved under this write (expected revision ` +
          `${String(expectedRevision)}); nothing was written and nothing is retried — read it again and re-judge`,
        register,
      };
    },
    storeUnavailable: ({ doing, reason }) => ({
      code: codes.storeUnavailable,
      message:
        `the store could not ${doing} for the recipe ${register} register: ${reason} — nothing was read from ` +
        "or written to the retired file; run `slopweaver store status`",
      reason,
      register,
    }),
  };
}

/** The two store failures no register table carries. */
export const RecipeStoreErrors = {
  definitionsImportAmbiguous: ({
    recipeId,
    files,
  }: {
    recipeId: string;
    files: readonly string[];
  }): RecipeDefinitionsImportAmbiguousError => ({
    code: "RECIPE_DEFINITIONS_IMPORT_AMBIGUOUS",
    files,
    message:
      `the retired definitions directory holds ${String(files.length)} files claiming recipe '${recipeId}' ` +
      `(${files.join(", ")}); nothing was imported — keep one, move the others aside, then run the verb again`,
    recipeId,
  }),
  metricsPushPayloadUnreadable: ({
    path,
    detail,
  }: {
    path: string;
    detail: string;
  }): RecipeMetricsPushPayloadUnreadableError => ({
    code: "METRICS_PUSH_PAYLOAD_UNREADABLE",
    detail,
    message: `the metrics payload ${path} could not be read back to record it: ${detail}`,
    path,
  }),
} as const;
