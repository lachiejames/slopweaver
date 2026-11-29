/**
 * Why the console's store listener is down, in the words the Queue page may show, and whether trying again soon can
 * help. Pure, and it imports only types, so the page's wire reader can use it as well as the server.
 *
 * **Never the listener's own message.** A watch failure carries the driver's `Error.message` (`./storeQueueWatch.ts`)
 * and an unreadable secret the filesystem's, and either can name a host or a path. So what crosses to the page is a
 * fixed sentence per code, the one number a trusted field gives (how many triggers are missing) its only variable part.
 *
 * **Two kinds of failure.** A store lacking its triggers, a store not selected, one off this machine, or a secret that
 * cannot be read stays that way until somebody runs a command or fixes a file, so reconnecting every few seconds only
 * spends connections: the listener re-checks on a slow interval instead, which a later `slopweaver store push` satisfies
 * without restarting the console. A store that stopped answering, or a `LISTEN` or trigger read that failed, can come
 * back by itself, so those keep the doubling backoff.
 */
import type { StoreQueueSelectionError } from "./storeQueueCore";
import type { StoreQueueWatchError } from "./storeQueueWatch";

/** The store-url secret exists but could not be read. */
export interface StoreSecretUnreadableError {
  readonly code: "STORE_SECRET_UNREADABLE";
  readonly message: string;
}

/** The secret's refusal. */
export const StoreSecretErrors = {
  unreadable: ({ cause }: { cause: unknown }): StoreSecretUnreadableError => ({
    code: "STORE_SECRET_UNREADABLE",
    message: `secrets/store-url could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
  }),
} as const;

/** Why the console's store listener ended other than by the broker's abort. */
export type ConsoleStoreQueueError = StoreQueueSelectionError | StoreQueueWatchError | StoreSecretUnreadableError;

/** Every code a store listener can end with, as the wire carries it. */
export const STORE_LISTENER_FAILURE_CODES = [
  "STORE_URL_MISSING",
  "STORE_URL_REMOTE",
  "STORE_SECRET_UNREADABLE",
  "TRIGGER_READ_FAILED",
  "TRIGGERS_MISSING",
  "LISTEN_FAILED",
  "HEARTBEAT_FAILED",
] as const satisfies readonly ConsoleStoreQueueError["code"][];

/** One code a store listener can end with. */
export type StoreListenerFailureCode = (typeof STORE_LISTENER_FAILURE_CODES)[number];

/** Why the store listener is down, as the page may show it. */
export interface StoreListenerFailure {
  readonly code: StoreListenerFailureCode;
  readonly message: string;
}

/** Whether a failure is worth retrying soon (`backoff`) or only on the slow interval (`slow-recheck`). */
export type StoreRetryClass = "backoff" | "slow-recheck";

/**
 * Whether a value is one of the codes a store listener ends with.
 *
 * @param value anything, a code read off the wire included
 * @returns true for one of {@link STORE_LISTENER_FAILURE_CODES}
 */
export function isStoreListenerFailureCode(value: unknown): value is StoreListenerFailureCode {
  return (STORE_LISTENER_FAILURE_CODES as readonly unknown[]).includes(value);
}

/** The one sentence each code with no variable part may show. */
const FIXED_SENTENCES: Readonly<Record<Exclude<StoreListenerFailureCode, "TRIGGERS_MISSING">, string>> = {
  HEARTBEAT_FAILED: "the store stopped answering",
  LISTEN_FAILED: "the store's LISTEN could not open",
  STORE_SECRET_UNREADABLE: "the store secret could not be read",
  STORE_URL_MISSING: "no store is selected",
  STORE_URL_REMOTE: "the selected store is not on this machine",
  TRIGGER_READ_FAILED: "the store's triggers could not be read",
};

/** The missing-trigger sentence, its count the only part a reader lets vary. */
const TRIGGERS_MISSING_SENTENCE = /^the store lacks (\d+) notify trigger\(s\); run `slopweaver store push`$/u;

/**
 * The missing-trigger sentence for a count.
 *
 * @param count how many notify triggers the store lacks
 * @returns the sentence, naming the command that installs them
 */
function triggersMissingSentence({ count }: { count: number }): string {
  return `the store lacks ${count} notify trigger(s); run \`slopweaver store push\``;
}

/**
 * The page's words for why the listener ended: a fixed sentence per code, never the error's own message.
 *
 * @param error the listener's failure, as the store connection returned it
 * @returns the code and the sentence the page may show
 */
export function publicStoreListenerFailure({ error }: { error: ConsoleStoreQueueError }): StoreListenerFailure {
  if (error.code === "TRIGGERS_MISSING") {
    return { code: error.code, message: triggersMissingSentence({ count: error.missing.length }) };
  }
  return { code: error.code, message: FIXED_SENTENCES[error.code] };
}

/**
 * Whether a reason read off the wire is exactly what {@link publicStoreListenerFailure} says for its code, so a reader
 * shows no words the server's fixed sentences do not: the missing-trigger count is the one part allowed to vary, and
 * only as a plain decimal.
 *
 * @param code the reason's code
 * @param message the words it carries
 * @returns true only for the fixed sentence for that code
 */
export function isPublicStoreListenerFailure({ code, message }: StoreListenerFailure): boolean {
  if (code !== "TRIGGERS_MISSING") {
    return message === FIXED_SENTENCES[code];
  }
  const count = TRIGGERS_MISSING_SENTENCE.exec(message)?.[1];
  return count !== undefined && message === triggersMissingSentence({ count: Number(count) });
}

/**
 * Whether trying again soon can fix a failure.
 *
 * @param code the failure's code
 * @returns `slow-recheck` for one only a command or a fixed file can change, `backoff` for one that can pass by itself
 */
export function storeRetryClassOf({ code }: { code: StoreListenerFailureCode }): StoreRetryClass {
  switch (code) {
    case "TRIGGERS_MISSING":
    case "STORE_URL_MISSING":
    case "STORE_URL_REMOTE":
    case "STORE_SECRET_UNREADABLE":
      return "slow-recheck";
    case "TRIGGER_READ_FAILED":
    case "LISTEN_FAILED":
    case "HEARTBEAT_FAILED":
      return "backoff";
    default: {
      const unreachable: never = code;
      return unreachable;
    }
  }
}
