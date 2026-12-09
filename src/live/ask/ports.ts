/**
 * The Slack ask ledgers as ports over the store: the ask lifecycle, the ignored-asks registry and the ignored-
 * conversations registry (ledgers `slack-asks`, `slack-ignored-asks`, `slack-ignored-conversations`).
 *
 * The three travel together as {@link SlackAskLedgers}, built once at a composition root by {@link slackAskLedgers} and
 * handed down as ONE required field. Each port is written over the ledger's operations, so production runs it over the
 * store (`src/store/ledgerRegister.ts`) and a unit test over `inMemoryLedger`, the real orchestration over an array.
 *
 * ## One stream
 *
 * Every line of every ask ledger sits in the single stream `''`. The old files were one file each, and the import
 * assigns a stream per FILE, so a line of an imported log cannot be filed under its ask. {@link AskLifecyclePort.readAsk}
 * therefore filters the one stream by the ask's own `(channel, messageTs)`.
 *
 * ## A store outage refuses
 *
 * Every read is a `Result`: an outage is `ASK_LEDGER_STORE_UNAVAILABLE`, never `""` and never the old file.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  type LedgerOperations,
  type LedgerSeams,
  ledgerRegister,
  productionLedgerSeams,
} from "../../store/ledgerRegister.js";
import type { LedgerId } from "../../store/schema/ledgerLine.js";
import { asksImportFiles, ignoredAsksImportFiles, ignoredConversationsImportFiles } from "./askHomeImport.js";
import { type AskLedgerError, AskLedgerErrors, type AskLedgerName } from "./errors.js";
import type { AskIdentity } from "./identity.js";
import { readLedgerText } from "./ledgerText.js";
import {
  type AppendableAskLifecycleEvent,
  askLifecycleEventLine,
  askLifecycleKey,
  foldAskLifecycle,
  parseAskLifecycleLog,
} from "./lifecycle.js";
import type { CapturedEvent } from "./lifecycleEvents.js";

/** The ask lifecycle: one ledger of events whose physical order is the fold. */
export interface AskLifecyclePort {
  /** Append one event, durably. */
  readonly append: (request: {
    readonly home: string;
    readonly event: AppendableAskLifecycleEvent;
  }) => Promise<Result<void, AskLedgerError>>;
  /** Append this ask's `captured` event unless one is already there; at most once even across two racing entrances. */
  readonly ensureCaptured: (request: {
    readonly home: string;
    readonly event: CapturedEvent;
  }) => Promise<Result<{ readonly created: boolean }, AskLedgerError>>;
  /** The whole log as the text the file held, so `parseAskLifecycleLog` is unchanged. */
  readonly readAll: (request: { readonly home: string }) => Promise<Result<string, AskLedgerError>>;
  /** The lines of one ask only, as text. */
  readonly readAsk: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
  }) => Promise<Result<string, AskLedgerError>>;
}

/** An ignore registry: append a line, read the whole text. One interface, two instances. */
export interface IgnoreLedgerPort {
  readonly append: (request: { readonly home: string; readonly line: string }) => Promise<Result<void, AskLedgerError>>;
  readonly readAllText: (request: { readonly home: string }) => Promise<Result<string, AskLedgerError>>;
}

/** The three ask ledgers, passed as one required field through every deps object. */
export interface SlackAskLedgers {
  readonly asks: AskLifecyclePort;
  readonly ignoredAsks: IgnoreLedgerPort;
  readonly ignoredConversations: IgnoreLedgerPort;
}

/** The ledger operations an ask port is written over. */
export type AskLedgerOperations = LedgerOperations<AskLedgerError>;

/**
 * The failure factories of one ask ledger, bound to its name.
 *
 * @returns the factories the store plumbing is handed
 */
export function askLedgerFactories({ ledger }: { ledger: AskLedgerName }): LedgerSeams<AskLedgerError>["errors"] {
  return {
    alreadyAppended: ({ seq, uniqueKey }) => AskLedgerErrors.alreadyAppended({ ledger, seq, uniqueKey }),
    importUnreadable: ({ detail, source }) => AskLedgerErrors.importUnreadable({ detail, ledger, source }),
    lineInvalid: ({ detail }) => AskLedgerErrors.lineInvalid({ detail, ledger }),
    storeUnavailable: ({ doing, reason }) => AskLedgerErrors.storeUnavailable({ doing, ledger, reason }),
  };
}

/**
 * The ask lifecycle port over whichever ledger operations it is handed.
 *
 * @param ledger the `slack-asks` ledger's operations
 * @returns the port
 */
export function askLifecyclePortOver({ ledger }: { ledger: AskLedgerOperations }): AskLifecyclePort {
  const readAll: AskLifecyclePort["readAll"] = ({ home }) => readLedgerText({ home, ledger });
  return {
    append: async ({ home, event }) => {
      const appended = await ledger.append({
        home,
        line: askLifecycleEventLine({ event }),
        stream: "",
        uniqueKey: undefined,
      });
      return appended.isErr() ? err(appended.error) : ok(undefined);
    },
    ensureCaptured: async ({ home, event }) => {
      const text = await readAll({ home });
      if (text.isErr()) {
        return err(text.error);
      }
      const key = askLifecycleKey({ askIdentity: event });
      if (foldAskLifecycle({ events: parseAskLifecycleLog({ text: text.value }).events }).has(key)) {
        return ok({ created: false });
      }
      const appended = await ledger.append({
        home,
        line: askLifecycleEventLine({ event }),
        stream: "",
        uniqueKey: `captured:${key}`,
      });
      if (appended.isOk()) {
        return ok({ created: true });
      }
      if (appended.error.code === "ASK_LEDGER_ALREADY_APPENDED") {
        return ok({ created: false });
      }
      return err(appended.error);
    },
    readAll,
    readAsk: async ({ home, identity }) => {
      const text = await readAll({ home });
      if (text.isErr()) {
        return err(text.error);
      }
      const key = askLifecycleKey({ askIdentity: identity });
      const own = text.value
        .split("\n")
        .filter((line) =>
          parseAskLifecycleLog({ text: line }).events.some((event) => askLifecycleKey({ askIdentity: event }) === key),
        );
      return ok(own.map((line) => `${line}\n`).join(""));
    },
  };
}

/**
 * An ignore registry port over whichever ledger operations it is handed.
 *
 * @param ledger the registry's ledger operations
 * @returns the port
 */
export function ignoreLedgerPortOver({ ledger }: { ledger: AskLedgerOperations }): IgnoreLedgerPort {
  return {
    append: async ({ home, line }) => {
      const appended = await ledger.append({ home, line, stream: "", uniqueKey: undefined });
      return appended.isErr() ? err(appended.error) : ok(undefined);
    },
    readAllText: ({ home }) => readLedgerText({ home, ledger }),
  };
}

/**
 * The three ports over three ledgers.
 *
 * @param asks the `slack-asks` operations
 * @param ignoredAsks the `slack-ignored-asks` operations
 * @param ignoredConversations the `slack-ignored-conversations` operations
 * @returns the bundle
 */
export function askLedgersOver({
  asks,
  ignoredAsks,
  ignoredConversations,
}: {
  asks: AskLedgerOperations;
  ignoredAsks: AskLedgerOperations;
  ignoredConversations: AskLedgerOperations;
}): SlackAskLedgers {
  return {
    asks: askLifecyclePortOver({ ledger: asks }),
    ignoredAsks: ignoreLedgerPortOver({ ledger: ignoredAsks }),
    ignoredConversations: ignoreLedgerPortOver({ ledger: ignoredConversations }),
  };
}

/**
 * One ask ledger's production operations: the store the home selects, and its old file imported once.
 *
 * @param ledger which ledger
 * @param importFiles that ledger's listing of its old file
 * @returns the operations
 */
function productionOperations({
  ledger,
  importFiles,
}: {
  ledger: Extract<LedgerId, AskLedgerName>;
  importFiles: LedgerSeams<AskLedgerError>["importFiles"];
}): AskLedgerOperations {
  return ledgerRegister({
    seams: productionLedgerSeams({ errors: askLedgerFactories({ ledger }), importFiles, ledger }),
  });
}

/**
 * The production ask ledgers, built once at a composition root.
 *
 * @returns the three ports over the store
 */
export function slackAskLedgers(): SlackAskLedgers {
  return askLedgersOver({
    asks: productionOperations({ importFiles: asksImportFiles, ledger: "slack-asks" }),
    ignoredAsks: productionOperations({ importFiles: ignoredAsksImportFiles, ledger: "slack-ignored-asks" }),
    ignoredConversations: productionOperations({
      importFiles: ignoredConversationsImportFiles,
      ledger: "slack-ignored-conversations",
    }),
  });
}
