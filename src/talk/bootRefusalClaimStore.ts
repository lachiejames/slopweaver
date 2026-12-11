/**
 * The boot-refusal wake's claims (`./bootRefusalWakeShell.ts`): one row per register card the courier has woken the
 * chair for, in the store's `talk-boot-refusal-claims` keyed register, keyed by the card's id.
 *
 * ## In the store, not the runtime directory
 *
 * The claim's exclusion must OUTLIVE the pass that took it: a claim kept after a keystroke that may have landed is what
 * stops every later courier — a restart, a re-exec, a reboot — typing the same line again. By `../stateRuntime.ts`'s own
 * test that makes it a durable row, not a lock file. The row is the authority; the retired
 * `$SLOPWEAVER_HOME/talk/boot-refusals/` directory is imported once (`./bootRefusalClaimHomeImport.ts`) and never read
 * again.
 *
 * ## Claim, and release, each one statement and never retried
 *
 * A claim is a create-once insert: exactly one of two overlapping passes gets the row, and the other is told `taken`.
 * A release is a compare-and-delete pinned to the revision the claimer inserted, so it can never remove a claim another
 * pass took meanwhile; a conflict is returned to the caller, which reports it, and nothing reads the row again to try
 * a second time. An unreachable store is a typed refusal, never a file: the courier then types nothing and the tick's
 * BOOTS REFUSED digest is the backstop (`../supervisor/digestBootsRefused.ts`).
 */
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import {
  type KeyedRegisterOperations,
  type KeyedRegisterSeams,
  keyedRegister,
  productionKeyedRegisterSeams,
} from "../store/keyedRegister.js";

import { type BootRefusalClaimError, BootRefusalClaimErrors } from "./bootRefusalClaimErrors.js";
import { readBootRefusalClaimImport } from "./bootRefusalClaimHomeImport.js";

/** What one claim row holds: when it was taken. Diagnostic only — a claim never expires. */
export interface BootRefusalClaimDocument {
  readonly claimedAtIso: string;
}

/** What the claimer holds: the card, and the revision its release is pinned to. */
export interface BootRefusalClaimHandle {
  readonly cardId: string;
  readonly revision: number;
}

/** The claim register behind one port, required by the wake rather than defaulted inside it. */
export interface BootRefusalClaimPort {
  /** Every card already claimed; an unreadable row refuses the read rather than reading as unclaimed. */
  readonly claimedCardIds: (request: {
    readonly home: string;
  }) => Promise<Result<ReadonlySet<string>, BootRefusalClaimError>>;
  /** Take one card's claim: `claimed` with the handle, `taken` when another pass holds it. */
  readonly claim: (request: {
    readonly home: string;
    readonly cardId: string;
    readonly claimedAtIso: string;
  }) => Promise<
    Result<
      { readonly kind: "claimed"; readonly handle: BootRefusalClaimHandle } | { readonly kind: "taken" },
      BootRefusalClaimError
    >
  >;
  /** Remove the claim this handle names, at its revision; a conflict is returned, never retried. */
  readonly release: (request: {
    readonly home: string;
    readonly handle: BootRefusalClaimHandle;
  }) => Promise<Result<void, BootRefusalClaimError>>;
}

/** The register's seams bar the connection, as the keyed adapter takes them. */
export type BootRefusalClaimSeams = Omit<
  KeyedRegisterSeams<BootRefusalClaimDocument, BootRefusalClaimError>,
  "connect"
>;

/** The register's operations, as the port below is handed them. */
type ClaimOperations = KeyedRegisterOperations<BootRefusalClaimDocument, BootRefusalClaimError>;

/** How many claims one `list` statement reads: an open register card is rare, so one page is the usual whole. */
const CLAIM_PAGE = 200;

/**
 * Decode one stored claim.
 *
 * @param key the card id the row is keyed by
 * @param value the stored document
 * @returns the claim, or `BOOT_REFUSAL_CLAIM_INVALID` naming the card
 */
function decodeClaim({
  key,
  value,
}: {
  key: string;
  value: unknown;
}): Result<BootRefusalClaimDocument, BootRefusalClaimError> {
  const claimedAtIso = isRecord(value) ? value["claimedAtIso"] : undefined;
  if (typeof claimedAtIso !== "string" || claimedAtIso === "") {
    return err(BootRefusalClaimErrors.invalid({ detail: "a claim names the instant it was taken", key }));
  }
  return ok({ claimedAtIso });
}

/**
 * The register's seams bar the connection: the retired directory's import, the decoder and this domain's errors.
 *
 * @returns the import read, decoder and error factories
 */
export function bootRefusalClaimDomainSeams(): BootRefusalClaimSeams {
  return {
    decodeStored: decodeClaim,
    errors: {
      alreadyExists: BootRefusalClaimErrors.alreadyExists,
      importUnreadable: BootRefusalClaimErrors.importUnreadable,
      invalid: BootRefusalClaimErrors.invalid,
      revisionConflict: ({ key }) => BootRefusalClaimErrors.revisionConflict({ key }),
      storeUnavailable: BootRefusalClaimErrors.storeUnavailable,
    },
    readImport: readBootRefusalClaimImport,
  };
}

/**
 * Every claimed card, paged in key order until a short page.
 *
 * @param claims the register's operations
 * @param home the state home the register answers for
 * @returns the claimed card ids, or the first failure — a row that will not decode included
 */
async function readClaimedCardIds({
  claims,
  home,
}: {
  claims: ClaimOperations;
  home: string;
}): Promise<Result<ReadonlySet<string>, BootRefusalClaimError>> {
  const claimed = new Set<string>();
  let afterKey: string | undefined;
  for (;;) {
    const page = await claims.list({ afterKey, home, keyPrefix: undefined, limit: CLAIM_PAGE });
    if (page.isErr()) {
      return err(page.error);
    }
    for (const row of page.value) {
      if (row.decoded.isErr()) {
        return err(row.decoded.error);
      }
      claimed.add(row.key);
    }
    if (page.value.length < CLAIM_PAGE) {
      return ok(claimed);
    }
    afterKey = page.value.at(-1)!.key;
  }
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param claims the register's operations
 * @returns the port
 */
export function bootRefusalClaimPortOver({ claims }: { claims: ClaimOperations }): BootRefusalClaimPort {
  return {
    claim: async ({ home, cardId, claimedAtIso }) => {
      const inserted = await claims.insertIfAbsent({ document: { claimedAtIso }, home, key: cardId });
      if (inserted.isOk()) {
        return ok({ handle: { cardId, revision: inserted.value.revision }, kind: "claimed" as const });
      }
      if (inserted.error.code === "BOOT_REFUSAL_CLAIM_ALREADY_EXISTS") {
        return ok({ kind: "taken" as const });
      }
      return err(inserted.error);
    },
    claimedCardIds: ({ home }) => readClaimedCardIds({ claims, home }),
    release: ({ home, handle }) =>
      claims.compareAndDelete({ expectedRevision: handle.revision, home, key: handle.cardId }),
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port the courier's boot-refusal pass is handed at its composition root
 */
export function bootRefusalClaimPort(): BootRefusalClaimPort {
  return bootRefusalClaimPortOver({
    claims: keyedRegister({
      seams: productionKeyedRegisterSeams({ ...bootRefusalClaimDomainSeams(), register: "talk-boot-refusal-claims" }),
    }),
  });
}
