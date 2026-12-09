/**
 * The recipe definitions over the store — the `recipe-definitions` register of `keyed_register`
 * (`src/store/keyedRegister.ts`), one row per recipe keyed by its `recipeId`. It replaced the directory
 * `$SLOPWEAVER_HOME/live/recipe/definitions/`, imported ONCE (`./definitionHomeImport.ts`) and never read again.
 *
 * ## The row holds the RAW document
 *
 * A definition is shared by every checkout on the machine and written by several verbs, each of which sets only its
 * own keys (`./failureHoldStore.ts` writes `hold` and nothing else). Re-serialising a parsed {@link RecipeDefinition}
 * would drop a field this build does not know and write back the defaults the parse filled in, so the register
 * stores the document as written and every read parses it here. A row that does not parse is never hidden: `list`
 * reports it as REJECTED beside the readable rows, and `get` hands back the raw document and the parse failure, so
 * a writer can refuse to write over somebody's row and `automation retire` can still remove it.
 *
 * ## Writes are one statement, never retried
 *
 * `create` is insert-if-absent (`RECIPE_DEFINITION_ALREADY_EXISTS` when the key is taken), `replace` and `remove`
 * are a compare-and-set on the revision a caller read (`RECIPE_DEFINITION_REVISION_CONFLICT` when another writer
 * moved it). The definition-holds lock the writers take still serialises their read-judge-write, so a conflict under
 * it means another vintage wrote and refusing is right. A document this build's own reader refuses, or one naming
 * another recipe than its key, is `RECIPE_DEFINITION_INVALID` and is never written.
 *
 * ## A store outage is a refusal, never the directory
 *
 * Every store failure is `RECIPE_DEFINITIONS_STORE_UNAVAILABLE`; nothing here reads the retired files instead.
 */
import { err, ok, type Result } from "../../lib/result.js";
import {
  type KeyedRegisterOperations,
  type KeyedRegisterSeams,
  keyedRegister,
  productionKeyedRegisterSeams,
} from "../../store/keyedRegister.js";
import {
  parseRecipeDefinition,
  type RecipeDefinition,
  type RecipeDefinitionError,
  RecipeDefinitionErrors,
} from "./definition.js";
import { readDefinitionHomeImport } from "./definitionHomeImport.js";
import type { RecipeError } from "./errors.js";
import { recipeStoreErrors } from "./storeErrors.js";

/** How many rows one page of the listing reads; a caller that needs every row is paged, never handed one string. */
const DEFINITION_PAGE_SIZE = 500;

/**
 * One row that could not become a runnable recipe, and where it sits.
 *
 * `file` is the row's address spelled as the file it was — `<recipeId>.json` — so every line that named a rejected
 * file still names the same thing.
 */
export interface RejectedRecipeDefinition {
  readonly file: string;
  readonly error: RecipeDefinitionError;
}

/** One readable row: the parsed definition, the revision a writer pins to, and when it was created and last written. */
interface StoredRecipeDefinition {
  readonly definition: RecipeDefinition;
  readonly revision: number;
  /** When the row was created — for an imported row, its retired file's modification time. */
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Every row of the register: the readable ones in key order, and, separately, every one that would not parse. */
interface RecipeDefinitionListing {
  readonly definitions: readonly StoredRecipeDefinition[];
  readonly rejected: readonly RejectedRecipeDefinition[];
}

/** One row as stored: the raw document, its parse, its revision and when it was last written. */
export interface StoredRecipeDefinitionRow {
  readonly recipeId: string;
  /** The document exactly as stored, `unknown` on purpose — `jsonb` is not validation. */
  readonly document: unknown;
  /** The document read by this build's own parser, or why it would not read. */
  readonly definition: Result<RecipeDefinition, RecipeDefinitionError>;
  readonly revision: number;
  readonly updatedAt: Date;
}

/** The one door every reader and writer of a recipe definition goes through. */
export interface RecipeDefinitionPort {
  /** Every row, readable and rejected, in key order. */
  readonly list: (request: { readonly home: string }) => Promise<Result<RecipeDefinitionListing, RecipeError>>;
  /** One row, readable or not, or `undefined` when the register holds none for that recipe. */
  readonly get: (request: {
    readonly home: string;
    readonly recipeId: string;
  }) => Promise<Result<StoredRecipeDefinitionRow | undefined, RecipeError>>;
  /** Create a row at revision 1; the recipe id already taken is `RECIPE_DEFINITION_ALREADY_EXISTS`. */
  readonly create: (request: {
    readonly home: string;
    readonly recipeId: string;
    readonly document: unknown;
  }) => Promise<Result<StoredRecipeDefinitionRow, RecipeError>>;
  /** Replace a row iff it is still at `expectedRevision`; otherwise `RECIPE_DEFINITION_REVISION_CONFLICT`. */
  readonly replace: (request: {
    readonly home: string;
    readonly recipeId: string;
    readonly document: unknown;
    readonly expectedRevision: number;
  }) => Promise<Result<StoredRecipeDefinitionRow, RecipeError>>;
  /** Remove a row iff it is still at `expectedRevision`; otherwise `RECIPE_DEFINITION_REVISION_CONFLICT`. */
  readonly remove: (request: {
    readonly home: string;
    readonly recipeId: string;
    readonly expectedRevision: number;
  }) => Promise<Result<void, RecipeError>>;
}

/** The register the port runs over: raw documents, decoded by the port itself. */
export type RecipeDefinitionRegister = KeyedRegisterOperations<unknown, RecipeError>;

/**
 * One stored document read by this build's parser, and checked to name the recipe its row is keyed by.
 *
 * @param recipeId the row's key
 * @param document the stored document
 * @returns the definition, or why it is not one this row can run
 */
export function parseStoredDefinition({
  recipeId,
  document,
}: {
  recipeId: string;
  document: unknown;
}): Result<RecipeDefinition, RecipeDefinitionError> {
  const parsed = parseRecipeDefinition({ value: document });
  if (parsed.isErr()) {
    return parsed;
  }
  if (parsed.value.recipeId !== recipeId) {
    return err(
      RecipeDefinitionErrors.malformed({
        issues: [`recipeId: the row is keyed '${recipeId}' and carries recipe '${parsed.value.recipeId}'`],
      }),
    );
  }
  return ok(parsed.value);
}

/** A stored row in the port's shape. */
function rowOf({
  key,
  document,
  revision,
  updatedAt,
}: {
  key: string;
  document: unknown;
  revision: number;
  updatedAt: Date;
}): StoredRecipeDefinitionRow {
  return {
    definition: parseStoredDefinition({ document, recipeId: key }),
    document,
    recipeId: key,
    revision,
    updatedAt,
  };
}

/** Refuse a document this build's own reader would reject, before it reaches the register. */
function admitted({ recipeId, document }: { recipeId: string; document: unknown }): Result<unknown, RecipeError> {
  const parsed = parseStoredDefinition({ document, recipeId });
  if (parsed.isErr()) {
    return err(recipeStoreErrors({ register: "definitions" }).invalid({ detail: parsed.error.message, key: recipeId }));
  }
  return ok(document);
}

/** One listed row, sorted into the readable definitions or the rejected ones. */
function listedRow({
  key,
  stored,
}: {
  key: string;
  stored: { readonly document: unknown; readonly revision: number; readonly updatedAt: Date; readonly createdAt: Date };
}):
  | { readonly kind: "definition"; readonly definition: StoredRecipeDefinition }
  | { readonly kind: "rejected"; readonly rejected: RejectedRecipeDefinition } {
  const row = rowOf({ document: stored.document, key, revision: stored.revision, updatedAt: stored.updatedAt });
  if (row.definition.isErr()) {
    return { kind: "rejected", rejected: { error: row.definition.error, file: `${row.recipeId}.json` } };
  }
  return {
    definition: {
      createdAt: stored.createdAt,
      definition: row.definition.value,
      revision: row.revision,
      updatedAt: row.updatedAt,
    },
    kind: "definition",
  };
}

/** Sort one listed page onto the two accumulators, refusing at the first row whose stored form would not decode. */
function sortPage({
  entries,
  definitions,
  rejected,
}: {
  entries: readonly {
    readonly key: string;
    readonly decoded: Result<
      { readonly document: unknown; readonly revision: number; readonly updatedAt: Date; readonly createdAt: Date },
      RecipeError
    >;
  }[];
  definitions: StoredRecipeDefinition[];
  rejected: RejectedRecipeDefinition[];
}): Result<void, RecipeError> {
  for (const entry of entries) {
    if (entry.decoded.isErr()) {
      return err(entry.decoded.error);
    }
    const listed = listedRow({ key: entry.key, stored: entry.decoded.value });
    if (listed.kind === "definition") {
      definitions.push(listed.definition);
    } else {
      rejected.push(listed.rejected);
    }
  }
  return ok(undefined);
}

/** Every row of the register, page by page. */
async function listAll({
  register,
  home,
}: {
  register: RecipeDefinitionRegister;
  home: string;
}): Promise<Result<RecipeDefinitionListing, RecipeError>> {
  const definitions: StoredRecipeDefinition[] = [];
  const rejected: RejectedRecipeDefinition[] = [];
  let afterKey: string | undefined;
  for (;;) {
    const page = await register.list({ afterKey, home, keyPrefix: undefined, limit: DEFINITION_PAGE_SIZE });
    if (page.isErr()) {
      return err(page.error);
    }
    const sorted = sortPage({ definitions, entries: page.value, rejected });
    if (sorted.isErr()) {
      return err(sorted.error);
    }
    if (page.value.length < DEFINITION_PAGE_SIZE) {
      return ok({ definitions, rejected });
    }
    afterKey = page.value.at(-1)!.key;
  }
}

/**
 * The register seams every port shares bar the connection: the one-time import, the decoder and the errors.
 *
 * @returns the import read, the pass-through decoder (the port parses) and the definitions register's error factories
 */
export function recipeDefinitionDomainSeams(): Omit<KeyedRegisterSeams<unknown, RecipeError>, "connect"> {
  return {
    decodeStored: ({ value }) => ok(value),
    errors: recipeStoreErrors({ register: "definitions" }),
    readImport: ({ home }) => readDefinitionHomeImport({ home }),
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's reads and writes
 * @returns the port
 */
export function recipeDefinitionPortOver({ register }: { register: RecipeDefinitionRegister }): RecipeDefinitionPort {
  return {
    create: async ({ home, recipeId, document }) => {
      const checked = admitted({ document, recipeId });
      if (checked.isErr()) {
        return err(checked.error);
      }
      const written = await register.insertIfAbsent({ document: checked.value, home, key: recipeId });
      return written.map((stored) => rowOf(stored));
    },
    get: async ({ home, recipeId }) => {
      const found = await register.get({ home, key: recipeId });
      return found.map((stored) => (stored === undefined ? undefined : rowOf(stored)));
    },
    list: ({ home }) => listAll({ home, register }),
    remove: ({ home, recipeId, expectedRevision }) =>
      register.compareAndDelete({ expectedRevision, home, key: recipeId }),
    replace: async ({ home, recipeId, document, expectedRevision }) => {
      const checked = admitted({ document, recipeId });
      if (checked.isErr()) {
        return err(checked.error);
      }
      const written = await register.compareAndSet({ document: checked.value, expectedRevision, home, key: recipeId });
      return written.map((stored) => rowOf(stored));
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port every definition reader and writer is handed
 */
export function recipeDefinitionPort(): RecipeDefinitionPort {
  return recipeDefinitionPortOver({
    register: keyedRegister({
      seams: productionKeyedRegisterSeams({ ...recipeDefinitionDomainSeams(), register: "recipe-definitions" }),
    }),
  });
}
