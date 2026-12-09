/**
 * The switch journal's port over the store's `recipe-switches` ledger (`src/store/ledgerRegister.ts`): one line per
 * switch that changed a row, append-only, read by nothing in this build — it is the durable record of who asked for
 * each switch and on what words, so a wrong one is findable afterwards. The retired `switches.jsonl` is imported once,
 * line for line (`./rowSwitchHomeImport.ts`).
 */
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonStringify } from "#lib/safeJson.js";

import {
  type LedgerErrorFactories,
  type LedgerOperations,
  type LedgerSeams,
  ledgerRegister,
  productionLedgerSeams,
} from "../../store/ledgerRegister.js";
import { type AutomationSwitch, AutomationSwitchRuleErrors, type SwitchStoreError } from "./rowSwitch.js";
import { rowSwitchImportFiles } from "./rowSwitchHomeImport.js";

/** The switch journal: append one switch. */
export interface RowSwitchPort {
  readonly append: (request: {
    readonly home: string;
    readonly entry: AutomationSwitch;
  }) => Promise<Result<void, SwitchStoreError>>;
}

/** What an append's refusal names in place of the file it used to be. */
const JOURNAL = "the store's recipe-switches ledger";

/**
 * The ledger adapter's failure factories: every refusal to take a line is the journal's `SWITCH_JOURNAL_UNWRITABLE`,
 * the store's outage included; the retired file the import could not read is `SWITCH_JOURNAL_IMPORT_UNREADABLE`.
 *
 * @returns the factories `src/store/ledgerRegister.ts` takes
 */
function rowSwitchErrors(): LedgerErrorFactories<SwitchStoreError> {
  return {
    alreadyAppended: ({ uniqueKey }) =>
      AutomationSwitchRuleErrors.journalUnwritable({ detail: `a line already holds ${uniqueKey}`, path: JOURNAL }),
    importUnreadable: AutomationSwitchRuleErrors.journalImportUnreadable,
    lineInvalid: ({ detail }) => AutomationSwitchRuleErrors.journalUnwritable({ detail, path: JOURNAL }),
    storeUnavailable: ({ doing, reason }) =>
      AutomationSwitchRuleErrors.journalUnwritable({
        detail: `the store could not ${doing}: ${reason} — run \`slopweaver store status\``,
        path: JOURNAL,
      }),
  };
}

/**
 * The ledger seams every port shares bar the connection: the retired file's listing and the errors.
 *
 * @returns the import listing and error factories
 */
export function rowSwitchDomainSeams(): Pick<LedgerSeams<SwitchStoreError>, "errors" | "importFiles"> {
  return { errors: rowSwitchErrors(), importFiles: rowSwitchImportFiles };
}

/**
 * The port over whichever ledger operations it is handed.
 *
 * @param ledger the ledger's operations
 * @returns the port
 */
export function rowSwitchPortOver({ ledger }: { ledger: LedgerOperations<SwitchStoreError> }): RowSwitchPort {
  return {
    append: async ({ home, entry }) => {
      const appended = await ledger.append({
        home,
        line: safeJsonStringify({ label: "an automation switch", value: entry }),
        stream: "",
        uniqueKey: undefined,
      });
      if (appended.isErr()) {
        return err(appended.error);
      }
      return ok(undefined);
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the switch journal's port
 */
export function rowSwitchPort(): RowSwitchPort {
  return rowSwitchPortOver({
    ledger: ledgerRegister({ seams: productionLedgerSeams({ ...rowSwitchDomainSeams(), ledger: "recipe-switches" }) }),
  });
}
