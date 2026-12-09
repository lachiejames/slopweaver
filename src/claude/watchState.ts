/**
 * What `claude watch` remembers between ticks: the rotation record (which plan was last selected, and which plans are
 * held out until their reset) beside every store's last-known account. It is the `claude-watch-state` row of the
 * store's `singleton_register` (`src/store/singletonRegister.ts`), imported ONCE from the retired
 * `$SLOPWEAVER_HOME/claude-accounts/rotation-state.json` and changed only by compare-and-set.
 *
 * One row rather than a table: one watch writes the whole document once per tick, and the document is a handful of
 * aliases and instants. A conflict is never retried: two watches both passed the snapshot admission, and the loser's
 * tick reports it rather than overwriting a record the winner just wrote (`../cli/commands/claude/watch.ts`).
 *
 * ## Why this module never imports the store
 *
 * The watch loads it on every tick; the register's client lives in `./watchStateStore.ts`, which
 * {@link claudeWatchStatePort} imports only on the first read or write.
 *
 * ## A store outage is a refusal, never the retired file
 *
 * Once a row exists the file is never read again, and a store that cannot be reached is
 * `CLAUDE_WATCH_STATE_STORE_UNAVAILABLE`: a file that stopped being the authority is exactly how a record becomes
 * confidently wrong. The watch then runs a degraded tick that writes no state.
 */
import { errorMessage } from "#lib/errorMessage.js";
import { parseJson } from "#lib/jsonParse.js";
import { isRecord } from "#lib/parsers.js";
import { readStrictFileIfPresent } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../stateHome.js";
import type { SingletonRegisterSeams } from "../store/singletonRegister.js";
import { type ClaudeStoreIdentity, parseStoreIdentities } from "./checkoutIdentity.js";
import { type ClaudeRotationState, EMPTY_ROTATION_STATE, parseRotationState } from "./rotationState.js";

/** The watch's remembered state: the rotation record and every store's last-known account. */
export interface ClaudeWatchStateDocument {
  readonly rotation: ClaudeRotationState;
  readonly identities: readonly ClaudeStoreIdentity[];
}

/** The state of an install whose watch has never written one: nothing selected, nothing held, no store identified. */
export const EMPTY_CLAUDE_WATCH_STATE: ClaudeWatchStateDocument = { identities: [], rotation: EMPTY_ROTATION_STATE };

/**
 * The stored document, or the retired file, is not the declared shape.
 *
 * @internal
 */
export interface ClaudeWatchStateMalformedError {
  readonly code: "CLAUDE_WATCH_STATE_MALFORMED";
  readonly message: string;
}

/**
 * The retired `rotation-state.json` is there and could not be read or parsed, so it was not imported.
 *
 * @internal
 */
export interface ClaudeWatchStateImportUnreadableError {
  readonly code: "CLAUDE_WATCH_STATE_IMPORT_UNREADABLE";
  readonly message: string;
}

/**
 * The store could not be selected, reached or queried. Nothing was read or written.
 *
 * @internal
 */
export interface ClaudeWatchStateStoreUnavailableError {
  readonly code: "CLAUDE_WATCH_STATE_STORE_UNAVAILABLE";
  readonly message: string;
}

/**
 * Another watch wrote the state between this tick's read and its compare-and-set. Nothing was written.
 *
 * @internal
 */
export interface ClaudeWatchStateRevisionConflictError {
  readonly code: "CLAUDE_WATCH_STATE_REVISION_CONFLICT";
  readonly message: string;
  /** The revision this tick read and pinned to; `0` when it expected no row at all. */
  readonly expectedRevision: number;
}

/** Why the watch's state could not be read or written. */
export type ClaudeWatchStateError =
  | ClaudeWatchStateMalformedError
  | ClaudeWatchStateImportUnreadableError
  | ClaudeWatchStateStoreUnavailableError
  | ClaudeWatchStateRevisionConflictError;

/** The factory every refusal in this module goes through. */
const ClaudeWatchStateErrors = {
  importUnreadable: ({ path, reason }: { path: string; reason: string }): ClaudeWatchStateImportUnreadableError => ({
    code: "CLAUDE_WATCH_STATE_IMPORT_UNREADABLE",
    message: `the retired watch state at ${path} could not be read, so it was not imported into the store (${reason})`,
  }),
  malformed: ({ detail, where }: { detail: string; where: string }): ClaudeWatchStateMalformedError => ({
    code: "CLAUDE_WATCH_STATE_MALFORMED",
    message: `${where} is not a Claude watch state document (${detail})`,
  }),
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): ClaudeWatchStateRevisionConflictError => ({
    code: "CLAUDE_WATCH_STATE_REVISION_CONFLICT",
    expectedRevision,
    message:
      `another claude watch wrote the watch state while this tick was deciding (read at revision ${String(expectedRevision)}), ` +
      "so nothing was written — two watches are running, and `slopweaver session standing` names both",
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): ClaudeWatchStateStoreUnavailableError => ({
    code: "CLAUDE_WATCH_STATE_STORE_UNAVAILABLE",
    message:
      `this install keeps claude watch's rotation record and store identities in the store, and the store could not ${doing} ` +
      `(\`slopweaver store status\` says what it is doing). The store said: ${reason}`,
  }),
} as const;

/**
 * Decode one value as the watch's state, from either of its two spellings.
 *
 * The STORED row is `{ rotation, identities }`. The retired file was the rotation record's fields flattened beside
 * `identities`. Both must be a record whose rotation half carries an `unavailable` list and an `identities` list, so a
 * value that is not a watch state is refused rather than read as an empty one; within those lists the existing
 * parsers keep their tolerance for a single malformed entry.
 *
 * @param value the decoded JSON
 * @param where what the value is, finishing "… is not a Claude watch state document"
 * @param flat whether this is the retired file's flattened spelling
 * @returns the document, or why it is not one
 */
function decodeWatchState({
  flat,
  value,
  where,
}: {
  flat: boolean;
  value: unknown;
  where: string;
}): Result<ClaudeWatchStateDocument, ClaudeWatchStateMalformedError> {
  if (!isRecord(value)) {
    return err(ClaudeWatchStateErrors.malformed({ detail: "not an object", where }));
  }
  const rotation = flat ? value : value["rotation"];
  if (!isRecord(rotation) || !Array.isArray(rotation["unavailable"])) {
    return err(ClaudeWatchStateErrors.malformed({ detail: "no unavailable list", where }));
  }
  if (!Array.isArray(value["identities"])) {
    return err(ClaudeWatchStateErrors.malformed({ detail: "no identities list", where }));
  }
  return ok({ identities: parseStoreIdentities({ value }), rotation: parseRotationState({ value: rotation }) });
}

/**
 * Decode the stored `jsonb` document.
 *
 * @param value the row's document
 * @returns the document, or the malformed refusal
 */
function decodeStoredClaudeWatchState({
  value,
}: {
  value: unknown;
}): Result<ClaudeWatchStateDocument, ClaudeWatchStateMalformedError> {
  return decodeWatchState({ flat: false, value, where: "the store's claude-watch-state row" });
}

/**
 * Read the retired `rotation-state.json` for its one-time import.
 *
 * @param home the Slopweaver home it lived under
 * @returns its document, undefined when there is no file, or why it cannot be imported
 */
function readRetiredClaudeWatchState({
  home,
}: {
  home: string;
}): Result<ClaudeWatchStateDocument | undefined, ClaudeWatchStateError> {
  const path = stateHomePaths({ home }).claudeRotationStateImportJson;
  const text = readStrictFileIfPresent({ operation: "readRetiredClaudeWatchState", path });
  if (text.isErr()) {
    return err(ClaudeWatchStateErrors.importUnreadable({ path, reason: text.error.message }));
  }
  if (text.value === null) {
    return ok(undefined);
  }
  const parsed = parseJson({ text: text.value });
  if (parsed.isErr()) {
    return err(ClaudeWatchStateErrors.importUnreadable({ path, reason: "it is not JSON" }));
  }
  return decodeWatchState({ flat: true, value: parsed.value, where: path });
}

/** The watch's state as it stands, beside the revision a compare-and-set pins to (`null` when no row backs it). */
export interface ClaudeWatchStateSnapshot {
  readonly document: ClaudeWatchStateDocument;
  readonly revision: number | null;
}

/** The one door every reader and writer of the watch's state goes through. */
export interface ClaudeWatchStatePort {
  /** The row, else the one-time import of the retired file, else the empty state at revision `null`. */
  readonly read: (request: {
    readonly home: string;
  }) => Promise<Result<ClaudeWatchStateSnapshot, ClaudeWatchStateError>>;
  /** The row alone, never importing: what a `--dry-run` tick reads, so it creates nothing. */
  readonly peek: (request: {
    readonly home: string;
  }) => Promise<Result<ClaudeWatchStateSnapshot, ClaudeWatchStateError>>;
  /** Write the whole document iff the row is still at `expectedRevision` (`null`: iff there is no row). Never retried. */
  readonly compareAndSet: (request: {
    readonly document: ClaudeWatchStateDocument;
    readonly expectedRevision: number | null;
    readonly home: string;
  }) => Promise<Result<ClaudeWatchStateSnapshot, ClaudeWatchStateError>>;
}

/** The seams the port is built over. */
export type ClaudeWatchStateSeams = SingletonRegisterSeams<ClaudeWatchStateDocument, ClaudeWatchStateError>;

/**
 * The register seams every port shares bar the connection: the retired file's read, the decoder and the factories.
 *
 * @returns everything but `connect`
 */
export function claudeWatchStateDomainSeams(): Omit<ClaudeWatchStateSeams, "connect"> {
  return {
    decodeStored: ({ value }) => decodeStoredClaudeWatchState({ value }),
    errors: {
      revisionConflict: ClaudeWatchStateErrors.revisionConflict,
      storeUnavailable: ClaudeWatchStateErrors.storeUnavailable,
    },
    readImport: ({ home }) => readRetiredClaudeWatchState({ home }),
  };
}

/** The production loader: the store half of this port, imported on first use. */
async function loadStorePort(): Promise<ClaudeWatchStatePort> {
  const module = await import("./watchStateStore.js");
  return module.productionClaudeWatchStatePort();
}

/**
 * The port the watch's state is reached through: the store, its module loaded on the first read or write. Only
 * composition roots call this.
 *
 * It never REJECTS: a module that fails to load or an operation that throws is answered as
 * `CLAUDE_WATCH_STATE_STORE_UNAVAILABLE`, so the watch's degraded tick still runs.
 *
 * @param load where the store half comes from — the lazy import in production, a plain function in a test
 * @returns the port the watch uses
 */
export function claudeWatchStatePort({
  load = loadStorePort,
}: { load?: () => Promise<ClaudeWatchStatePort> } = {}): ClaudeWatchStatePort {
  let loaded: Promise<ClaudeWatchStatePort> | undefined;
  const loadOnce = (): Promise<ClaudeWatchStatePort> => {
    if (loaded !== undefined) {
      return loaded;
    }
    const loading = Promise.resolve().then(load);
    loaded = loading;
    return loading;
  };
  const settled = async <T>({
    doing,
    operation,
  }: {
    doing: string;
    operation: (port: ClaudeWatchStatePort) => Promise<Result<T, ClaudeWatchStateError>>;
  }): Promise<Result<T, ClaudeWatchStateError>> => {
    try {
      return await operation(await loadOnce());
    } catch (cause) {
      return err(ClaudeWatchStateErrors.storeUnavailable({ doing, reason: errorMessage({ error: cause }) }));
    }
  };
  return {
    compareAndSet: (request) => settled({ doing: "be written", operation: (port) => port.compareAndSet(request) }),
    peek: (request) => settled({ doing: "be read", operation: (port) => port.peek(request) }),
    read: (request) => settled({ doing: "be read", operation: (port) => port.read(request) }),
  };
}
