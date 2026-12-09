/**
 * The store behind `gmail draft --board`: a RECEIPT per `(slug, digest)` (keyed register
 * `gmail-board-draft-receipts`) and the CLAIM one press holds while it talks to Gmail (keyed register
 * `gmail-board-draft-claims`). Both are keyed `<slug>.<digest>`.
 *
 * ## Why a receipt alone is not enough
 *
 * The receipt is written AFTER Gmail answers, so two presses that overlap both read "no receipt" and both create a
 * draft (reproduced: exit codes `[0, 0]`, two draft ids, one receipt). The claim closes that window: it is inserted
 * (create-once) BEFORE the Gmail call, so exactly one press holds it, and the receipt is checked again once it is held,
 * because a press that finished between the first check and the claim has already written its receipt.
 *
 * ## The claim lives in the STORE, not the runtime directory
 *
 * A claim left by a crash after Gmail made the draft is the only thing stopping a duplicate, and the runtime directory
 * does not survive a reboot. So the claim is a durable row.
 *
 * ## A claim whose holder died is REFUSED, never taken over
 *
 * A press that crashed mid-call leaves its claim behind, and it may or may not have created the draft first — nothing
 * here can tell. Taking the claim over would risk the very duplicate this exists to prevent. So a claim naming a pid no
 * longer in the process table is refused as ABANDONED, and the owner clears it deliberately with
 * `gmail draft --board <slug> --expect <digest> --clear-abandoned-claim` AFTER looking in Gmail's drafts. A claim whose
 * holder is alive is never cleared.
 *
 * ## Release is a compare-and-delete on the press's own id
 *
 * A claim carries a random `claimId` and the press holds a handle naming it. A release reads the row and deletes it only
 * when it carries this press's own id, pinned to the revision it read: a claim another press took meanwhile is never
 * removed.
 */
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import {
  type KeyedRegisterOperations,
  type KeyedRegisterSeams,
  keyedRegister,
  productionKeyedRegisterSeams,
} from "../../../store/keyedRegister.js";
import { type GmailBoardDraftError, GmailBoardDraftErrors } from "./boardDraft.js";
import { readBoardDraftClaimImport, readBoardDraftReceiptImport } from "./boardDraftHomeImport.js";

/** What a press records once Gmail made its draft. */
export interface BoardDraftReceipt {
  readonly atIso: string;
  readonly digest: string;
  readonly draftId: string;
  readonly slug: string;
}

/** The claim a press holds: its own id, and its process — `null` when an imported claim file said nothing usable. */
export interface BoardDraftClaimRecord {
  readonly claimId: string;
  readonly pid: number | null;
}

/** The store's board-draft receipts and claims behind one port. */
export interface BoardDraftPort {
  /** The receipt of this exact mail, `undefined` when it was never drafted. */
  readonly receipt: (request: {
    readonly home: string;
    readonly slug: string;
    readonly digest: string;
  }) => Promise<Result<BoardDraftReceipt | undefined, GmailBoardDraftError>>;
  /** Record that this mail became a draft; a receipt already there is `ALREADY_DRAFTED`, naming that draft. */
  readonly recordReceipt: (request: {
    readonly home: string;
    readonly receipt: BoardDraftReceipt;
  }) => Promise<Result<void, GmailBoardDraftError>>;
  /** Take the claim, or answer who holds it. Never retried and never taken over. */
  readonly claim: (request: {
    readonly home: string;
    readonly slug: string;
    readonly digest: string;
    readonly claimId: string;
    readonly pid: number;
  }) => Promise<
    Result<
      { readonly kind: "taken" } | { readonly kind: "held"; readonly holder: BoardDraftClaimRecord },
      GmailBoardDraftError
    >
  >;
  /** Release this press's own claim: a claim already gone, or another press's, is left as it is. */
  readonly release: (request: {
    readonly home: string;
    readonly slug: string;
    readonly digest: string;
    readonly claimId: string;
  }) => Promise<Result<void, GmailBoardDraftError>>;
  /** Delete a claim whose holder is not alive; refuses (`IN_FLIGHT`) while the holder's pid is. */
  readonly clearAbandoned: (request: {
    readonly home: string;
    readonly slug: string;
    readonly digest: string;
    readonly pidAlive: (request: { readonly pid: number }) => boolean;
  }) => Promise<Result<void, GmailBoardDraftError>>;
}

/** The receipt register's seams bar the connection, as the keyed adapter takes them. */
export type BoardDraftReceiptSeams = Omit<KeyedRegisterSeams<BoardDraftReceipt, GmailBoardDraftError>, "connect">;
/** The claim register's seams bar the connection, as the keyed adapter takes them. */
export type BoardDraftClaimSeams = Omit<KeyedRegisterSeams<BoardDraftClaimRecord, GmailBoardDraftError>, "connect">;

/** The key one mail's receipt and claim are stored under. */
function keyOf({ slug, digest }: { slug: string; digest: string }): string {
  return `${slug}.${digest}`;
}

/** The failures both registers report, built as this domain's own errors. */
function boardDraftErrors(): BoardDraftReceiptSeams["errors"] {
  return {
    alreadyExists: GmailBoardDraftErrors.rowExists,
    importUnreadable: GmailBoardDraftErrors.importUnreadable,
    invalid: GmailBoardDraftErrors.invalid,
    revisionConflict: ({ key }) => GmailBoardDraftErrors.claimRevisionConflict({ key }),
    storeUnavailable: GmailBoardDraftErrors.storeUnavailable,
  };
}

/**
 * Decode one stored receipt.
 *
 * @param key the row's key
 * @param value the stored document
 * @returns the receipt, or `BOARD_DRAFT_INVALID` naming the key
 */
function decodeReceipt({
  key,
  value,
}: {
  key: string;
  value: unknown;
}): Result<BoardDraftReceipt, GmailBoardDraftError> {
  if (
    !isRecord(value) ||
    typeof value["atIso"] !== "string" ||
    typeof value["digest"] !== "string" ||
    typeof value["draftId"] !== "string" ||
    typeof value["slug"] !== "string"
  ) {
    return err(GmailBoardDraftErrors.invalid({ detail: "a receipt names its slug, digest, draft and instant", key }));
  }
  return ok({ atIso: value["atIso"], digest: value["digest"], draftId: value["draftId"], slug: value["slug"] });
}

/**
 * Decode one stored claim.
 *
 * @param key the row's key
 * @param value the stored document
 * @returns the claim, or `BOARD_DRAFT_INVALID` naming the key
 */
function decodeClaim({
  key,
  value,
}: {
  key: string;
  value: unknown;
}): Result<BoardDraftClaimRecord, GmailBoardDraftError> {
  if (
    !isRecord(value) ||
    typeof value["claimId"] !== "string" ||
    (value["pid"] !== null && typeof value["pid"] !== "number")
  ) {
    return err(GmailBoardDraftErrors.invalid({ detail: "a claim names its id and its process or null", key }));
  }
  return ok({ claimId: value["claimId"], pid: value["pid"] });
}

/**
 * The receipt register's seams bar the connection: the retired directory's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function boardDraftReceiptDomainSeams(): BoardDraftReceiptSeams {
  return { decodeStored: decodeReceipt, errors: boardDraftErrors(), readImport: readBoardDraftReceiptImport };
}

/**
 * The claim register's seams bar the connection: the retired directory's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function boardDraftClaimDomainSeams(): BoardDraftClaimSeams {
  return { decodeStored: decodeClaim, errors: boardDraftErrors(), readImport: readBoardDraftClaimImport };
}

/** The claim register's operations, as every claim helper below is handed them. */
type ClaimOperations = KeyedRegisterOperations<BoardDraftClaimRecord, GmailBoardDraftError>;
/** The receipt register's operations, as the receipt helper below is handed them. */
type ReceiptOperations = KeyedRegisterOperations<BoardDraftReceipt, GmailBoardDraftError>;

/**
 * Take the claim, or answer who holds it: a create-once insert, and on a clash the holder read back.
 *
 * @param claims the claim register's operations
 * @param request the press's home, mail, claim id and process
 * @returns `taken`, `held` naming the holder, or the register's failure
 */
async function takeClaim({
  claims,
  request,
}: {
  claims: ClaimOperations;
  request: Parameters<BoardDraftPort["claim"]>[0];
}): ReturnType<BoardDraftPort["claim"]> {
  const { home, slug, digest, claimId, pid } = request;
  const key = keyOf({ digest, slug });
  const inserted = await claims.insertIfAbsent({ document: { claimId, pid }, home, key });
  if (inserted.isOk()) {
    return ok({ kind: "taken" as const });
  }
  if (inserted.error.code !== "BOARD_DRAFT_ROW_EXISTS") {
    return err(inserted.error);
  }
  const holder = await claims.get({ home, key });
  if (holder.isErr()) {
    return err(holder.error);
  }
  if (holder.value === undefined) {
    // Released between this press's insert and its read: it neither holds the claim nor may assume it is free.
    return err(GmailBoardDraftErrors.claimRevisionConflict({ key }));
  }
  return ok({ holder: holder.value.document, kind: "held" as const });
}

/**
 * Delete a claim whose holder is not alive, refusing while the holder's pid is.
 *
 * @param claims the claim register's operations
 * @param request the home, the mail and the liveness probe
 * @returns ok once no abandoned claim remains, `IN_FLIGHT` while its holder lives
 */
async function clearAbandonedClaim({
  claims,
  request,
}: {
  claims: ClaimOperations;
  request: Parameters<BoardDraftPort["clearAbandoned"]>[0];
}): ReturnType<BoardDraftPort["clearAbandoned"]> {
  const { home, slug, digest, pidAlive } = request;
  const key = keyOf({ digest, slug });
  const held = await claims.get({ home, key });
  if (held.isErr()) {
    return err(held.error);
  }
  if (held.value === undefined) {
    return ok(undefined);
  }
  const { pid } = held.value.document;
  if (pid !== null && pidAlive({ pid })) {
    return err(GmailBoardDraftErrors.inFlight({ digest, pid, slug }));
  }
  return claims.compareAndDelete({ expectedRevision: held.value.revision, home, key });
}

/**
 * Record that this mail became a draft; a receipt already there is `ALREADY_DRAFTED`, naming the earlier draft.
 *
 * @param receipts the receipt register's operations
 * @param request the home and the receipt to record
 * @returns ok once recorded, `ALREADY_DRAFTED` when an earlier press recorded one
 */
async function recordOneReceipt({
  receipts,
  request,
}: {
  receipts: ReceiptOperations;
  request: Parameters<BoardDraftPort["recordReceipt"]>[0];
}): ReturnType<BoardDraftPort["recordReceipt"]> {
  const { home, receipt } = request;
  const key = keyOf({ digest: receipt.digest, slug: receipt.slug });
  const inserted = await receipts.insertIfAbsent({ document: receipt, home, key });
  if (inserted.isOk()) {
    return ok(undefined);
  }
  if (inserted.error.code !== "BOARD_DRAFT_ROW_EXISTS") {
    return err(inserted.error);
  }
  const earlier = await receipts.get({ home, key });
  if (earlier.isErr()) {
    return err(earlier.error);
  }
  if (earlier.value === undefined) {
    return err(GmailBoardDraftErrors.claimRevisionConflict({ key }));
  }
  return err(
    GmailBoardDraftErrors.alreadyDrafted({
      digest: receipt.digest,
      draftId: earlier.value.document.draftId,
      slug: receipt.slug,
    }),
  );
}

/**
 * Release this press's own claim — a compare-and-delete on its id; a claim already gone, or another press's, stays.
 *
 * @param claims the claim register's operations
 * @param request the home, the mail and the press's own claim id
 * @returns ok once this press holds no claim on the mail
 */
async function releaseOwnClaim({
  claims,
  request,
}: {
  claims: ClaimOperations;
  request: Parameters<BoardDraftPort["release"]>[0];
}): ReturnType<BoardDraftPort["release"]> {
  const { home, slug, digest, claimId } = request;
  const key = keyOf({ digest, slug });
  const held = await claims.get({ home, key });
  if (held.isErr()) {
    return err(held.error);
  }
  if (held.value === undefined || held.value.document.claimId !== claimId) {
    return ok(undefined);
  }
  return claims.compareAndDelete({ expectedRevision: held.value.revision, home, key });
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param receipts the receipt register's operations
 * @param claims the claim register's operations
 * @returns the port
 */
export function boardDraftPortOver({
  receipts,
  claims,
}: {
  receipts: ReceiptOperations;
  claims: ClaimOperations;
}): BoardDraftPort {
  return {
    claim: (request) => takeClaim({ claims, request }),
    clearAbandoned: (request) => clearAbandonedClaim({ claims, request }),
    receipt: async ({ home, slug, digest }) =>
      (await receipts.get({ home, key: keyOf({ digest, slug }) })).map((row) => row?.document),
    recordReceipt: (request) => recordOneReceipt({ receipts, request }),
    release: (request) => releaseOwnClaim({ claims, request }),
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port `gmail draft --board` is handed at its composition root
 */
export function boardDraftPort(): BoardDraftPort {
  return boardDraftPortOver({
    claims: keyedRegister({
      seams: productionKeyedRegisterSeams({ ...boardDraftClaimDomainSeams(), register: "gmail-board-draft-claims" }),
    }),
    receipts: keyedRegister({
      seams: productionKeyedRegisterSeams({
        ...boardDraftReceiptDomainSeams(),
        register: "gmail-board-draft-receipts",
      }),
    }),
  });
}
