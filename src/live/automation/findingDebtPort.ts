/**
 * The owed-findings register's port over the store's `recipe-finding-debts` keyed register
 * (`src/store/keyedRegister.ts`), one row per finding slug. The retired `finding-debt/` directory is imported once
 * (`./findingDebtHomeImport.ts`).
 *
 * Every write is ONE statement on the row's revision, never retried: a record is an insert when no row holds the
 * slug and a compare-and-set over the one that does; a clear is a compare-and-delete. A writer that loses the race
 * gets `FINDING_DEBT_REVISION_CONFLICT` (or `FINDING_DEBT_ALREADY_EXISTS`) and the next tick re-judges. The register
 * stores each row as JSON and this port decodes it ({@link decodeFindingDebt}), so a row that will not read as a debt
 * is named in `unread` and can still be replaced or cleared by its revision.
 */
import { err, ok, type Result } from "#lib/result.js";

import { isSafeSlug } from "../../handover/runStore.js";
import {
  type KeyedRegisterOperations,
  type KeyedRegisterSeams,
  keyedRegister,
  productionKeyedRegisterSeams,
} from "../../store/keyedRegister.js";
import { type RecipeError, RecipeErrors } from "./errors.js";
import { decodeFindingDebt, type FindingDebt, type FindingDebts } from "./findingDebt.js";
import { readRetiredFindingDebts } from "./findingDebtHomeImport.js";
import { recipeStoreErrors } from "./storeErrors.js";

/** The owed-findings register: record one, read all, clear one. */
export interface FindingDebtPort {
  /** Record a debt, replacing any earlier record of the same slug; a slug that is not safe is refused. */
  readonly record: (request: {
    readonly home: string;
    readonly debt: FindingDebt;
  }) => Promise<Result<void, RecipeError>>;
  /** Every debt in slug order, and the keys of the rows that would not read as one. */
  readonly readAll: (request: { readonly home: string }) => Promise<Result<FindingDebts, RecipeError>>;
  /** Remove one debt; one already gone is not an error. */
  readonly clear: (request: { readonly home: string; readonly finding: string }) => Promise<Result<void, RecipeError>>;
}

/** The register's rows as stored, decoded by this port rather than by the adapter. */
export type FindingDebtRegister = KeyedRegisterOperations<unknown, RecipeError>;

/** Rows read per page; the register is read whole, a page at a time. */
const PAGE_ROWS = 500;

/**
 * The register seams every port shares bar the connection: the retired directory's import, the pass-through decoder
 * (this port decodes) and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function findingDebtDomainSeams(): Omit<KeyedRegisterSeams<unknown, RecipeError>, "connect"> {
  return {
    decodeStored: ({ value }) => ok(value),
    errors: recipeStoreErrors({ register: "finding-debts" }),
    readImport: readRetiredFindingDebts,
  };
}

/** One listed row as the debt it records, or `null` when the row or its document would not decode. */
function debtOf({
  row,
}: {
  row: { readonly key: string; readonly decoded: Result<{ readonly document: unknown }, unknown> };
}): FindingDebt | null {
  if (row.decoded.isErr()) {
    return null;
  }
  return decodeFindingDebt({ key: row.key, value: row.decoded.value.document });
}

/**
 * Every row of the register, page by page, decoded as a debt or named unread.
 *
 * @param register the register's operations
 * @param home the home whose store is read
 * @returns the debts and the unread keys, or the refusal
 */
async function readAllDebts({
  register,
  home,
}: {
  register: FindingDebtRegister;
  home: string;
}): Promise<Result<FindingDebts, RecipeError>> {
  const debts: FindingDebt[] = [];
  const unread: string[] = [];
  let afterKey: string | undefined;
  for (;;) {
    const page = await register.list({ afterKey, home, keyPrefix: undefined, limit: PAGE_ROWS });
    if (page.isErr()) {
      return err(page.error);
    }
    for (const row of page.value) {
      const debt = debtOf({ row });
      if (debt === null) {
        unread.push(row.key);
      } else {
        debts.push(debt);
      }
    }
    const last = page.value.at(-1);
    if (last === undefined || page.value.length < PAGE_ROWS) {
      return ok({ debts, unread });
    }
    afterKey = last.key;
  }
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's operations
 * @returns the port
 */
export function findingDebtPortOver({ register }: { register: FindingDebtRegister }): FindingDebtPort {
  return {
    clear: async ({ home, finding }) => {
      const found = await register.get({ home, key: finding });
      if (found.isErr()) {
        return err(found.error);
      }
      if (found.value === undefined) {
        return ok(undefined);
      }
      return register.compareAndDelete({ expectedRevision: found.value.revision, home, key: finding });
    },
    readAll: ({ home }) => readAllDebts({ home, register }),
    record: async ({ home, debt }) => {
      if (!isSafeSlug({ slug: debt.finding })) {
        return err(
          RecipeErrors.findingDebtNotWritten({ detail: "the finding is not a safe slug", source: debt.finding }),
        );
      }
      const found = await register.get({ home, key: debt.finding });
      if (found.isErr()) {
        return err(found.error);
      }
      const written =
        found.value === undefined
          ? await register.insertIfAbsent({ document: debt, home, key: debt.finding })
          : await register.compareAndSet({
              document: debt,
              expectedRevision: found.value.revision,
              home,
              key: debt.finding,
            });
      return written.map(() => undefined);
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the owed-findings register's port
 */
export function findingDebtPort(): FindingDebtPort {
  return findingDebtPortOver({
    register: keyedRegister({
      seams: productionKeyedRegisterSeams({ ...findingDebtDomainSeams(), register: "recipe-finding-debts" }),
    }),
  });
}
