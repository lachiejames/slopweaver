/**
 * The ids a triage card showed the owner, pinned when the card is made, so their answer acts on exactly that set.
 *
 * A card names a sender group, but the group moves: mail arrives after the card is made, and snoozed mail comes back
 * into the inbox with its ORIGINAL received time. Acting on a fresh reading of the group — even one bounded by time —
 * would archive mail the owner never saw on the card. So `gmail triage --key <k> --pin <card-slug>` writes the group's ids as
 * they stand into the store's `gmail-triage-cards` register, keyed by the card slug, ONCE, and `gmail triage --card <card-slug>`
 * later prints the pinned ids a fresh reading still finds in the inbox (`pinnedStillInInbox`, `./triageActs.ts`).
 * Nothing else.
 *
 * Write-once, because a re-pin under a slug the owner has already been shown would silently widen what their answer covers:
 * a pin is an insert-if-absent, and a slug already taken is `CARD_ALREADY_PINNED`. Ids only, never a subject: a message id
 * names a message without saying anything about it.
 *
 * The pins of an install made before the store were files under `live/gmail/triage-cards/`; they are imported ONCE
 * (`./triageCardHomeImport.ts`) and never read again. A store that cannot be reached is `CARD_STORE_UNAVAILABLE`, never
 * that directory.
 */
import { z } from "zod";

import { err, ok, type Result } from "../../lib/result.js";
import {
  type KeyedRegisterOperations,
  type KeyedRegisterSeams,
  keyedRegister,
  productionKeyedRegisterSeams,
} from "../../store/keyedRegister.js";
import { readTriageCardImport } from "./triageCardHomeImport.js";

/** One card's pinned set. */
export interface GmailTriageCard {
  readonly schemaVersion: 1;
  readonly slug: string;
  /** The group key the ids were read from, for a reader checking the card and the pin agree. */
  readonly key: string;
  /** The reading's own instant — when the set was true. */
  readonly pinnedAtIso: string;
  readonly ids: readonly string[];
}

const CARD_SCHEMA = z.object({
  ids: z.array(z.string().min(1)).min(1),
  key: z.string().min(1),
  pinnedAtIso: z.string().min(1),
  schemaVersion: z.literal(1),
  slug: z.string().min(1),
});

/** No card is pinned under that slug — the card was made without a pin, or the slug is wrong. */
interface TriageCardNotPinnedError {
  readonly code: "CARD_NOT_PINNED";
  readonly message: string;
  readonly slug: string;
}

/** A pin already stands under that slug, and a pin is written once. */
interface TriageCardAlreadyPinnedError {
  readonly code: "CARD_ALREADY_PINNED";
  readonly message: string;
  readonly slug: string;
}

/** The stored row is there and is not a pin. */
interface TriageCardMalformedError {
  readonly code: "CARD_MALFORMED";
  readonly message: string;
  readonly slug: string;
}

/** The store could not be reached or queried. */
interface TriageCardStoreUnavailableError {
  readonly code: "CARD_STORE_UNAVAILABLE";
  readonly message: string;
  readonly reason: string;
}

/** A retired pin file, or the listing of them, would not read; none was imported. */
interface TriageCardImportUnreadableError {
  readonly code: "CARD_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** Every way pinning or reading a triage card fails. */
export type TriageCardError =
  | TriageCardNotPinnedError
  | TriageCardAlreadyPinnedError
  | TriageCardMalformedError
  | TriageCardStoreUnavailableError
  | TriageCardImportUnreadableError;

/** How to raise one. */
export const TriageCardErrors = {
  alreadyPinned: ({ slug }: { slug: string }): TriageCardAlreadyPinnedError => ({
    code: "CARD_ALREADY_PINNED",
    message: `a card is already pinned as ${slug}, and a pin is written once — card the group under a new slug`,
    slug,
  }),
  importUnreadable: ({ source, detail }: { source: string; detail: string }): TriageCardImportUnreadableError => ({
    code: "CARD_IMPORT_UNREADABLE",
    message: `the retired triage pin ${source} would not read, so no pin was imported: ${detail}`,
    source,
  }),
  malformed: ({ slug }: { slug: string }): TriageCardMalformedError => ({
    code: "CARD_MALFORMED",
    message: `the pin for card ${slug} is not a pin — act on nothing, and card the group again`,
    slug,
  }),
  notPinned: ({ slug }: { slug: string }): TriageCardNotPinnedError => ({
    code: "CARD_NOT_PINNED",
    message: `no ids are pinned for card ${slug} — act on nothing, and card the group again`,
    slug,
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): TriageCardStoreUnavailableError => ({
    code: "CARD_STORE_UNAVAILABLE",
    message: `the store could not ${doing} (Gmail triage cards), so act on nothing: ${reason}`,
    reason,
  }),
} as const;

/** The triage cards behind one port. */
export interface TriageCardPort {
  /** Pin a card's ids, once: a slug already taken is `CARD_ALREADY_PINNED`. */
  readonly pin: (request: {
    readonly home: string;
    readonly card: GmailTriageCard;
  }) => Promise<Result<void, TriageCardError>>;
  /** One card's pinned set: absent, malformed or unreachable are three different refusals. */
  readonly read: (request: {
    readonly home: string;
    readonly slug: string;
  }) => Promise<Result<GmailTriageCard, TriageCardError>>;
  /** Every pinned card by slug, each decoded on its own so one rotten pin is reported beside the good ones. */
  readonly listAll: (request: { readonly home: string }) => Promise<
    Result<
      readonly {
        readonly slug: string;
        readonly card: Result<GmailTriageCard, TriageCardError>;
      }[],
      TriageCardError
    >
  >;
}

/** The register's seams bar the connection, as the keyed adapter takes them. */
export type TriageCardSeams = Omit<KeyedRegisterSeams<GmailTriageCard, TriageCardError>, "connect">;

/** Pins fetched per page when every card is listed. */
const LIST_PAGE_ROWS = 500;

/**
 * Decode one stored pin: the schema, and a slug that is the row's own key.
 *
 * @param key the row's key
 * @param value the stored document
 * @returns the card, or `CARD_MALFORMED`
 */
function decodeCard({ key, value }: { key: string; value: unknown }): Result<GmailTriageCard, TriageCardError> {
  const card = CARD_SCHEMA.safeParse(value);
  if (!card.success || card.data.slug !== key) {
    return err(TriageCardErrors.malformed({ slug: key }));
  }
  return ok(card.data);
}

/**
 * The register's seams bar the connection: the retired directory's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function triageCardDomainSeams(): TriageCardSeams {
  return {
    decodeStored: decodeCard,
    errors: {
      alreadyExists: ({ key }) => TriageCardErrors.alreadyPinned({ slug: key }),
      importUnreadable: TriageCardErrors.importUnreadable,
      invalid: ({ key }) => TriageCardErrors.malformed({ slug: key }),
      // A pin is only ever inserted, never compare-and-set: a moved row can only be the store misbehaving.
      revisionConflict: ({ key }) =>
        TriageCardErrors.storeUnavailable({ doing: "change a pin", reason: `${key} moved while it was read` }),
      storeUnavailable: TriageCardErrors.storeUnavailable,
    },
    readImport: ({ home }) => readTriageCardImport({ home, importUnreadable: TriageCardErrors.importUnreadable }),
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's operations
 * @returns the port
 */
export function triageCardPortOver({
  register,
}: {
  register: KeyedRegisterOperations<GmailTriageCard, TriageCardError>;
}): TriageCardPort {
  return {
    listAll: async ({ home }) => {
      const cards: { slug: string; card: Result<GmailTriageCard, TriageCardError> }[] = [];
      let afterKey: string | undefined;
      for (;;) {
        const page = await register.list({ afterKey, home, keyPrefix: undefined, limit: LIST_PAGE_ROWS });
        if (page.isErr()) {
          return err(page.error);
        }
        for (const row of page.value) {
          cards.push({ card: row.decoded.map((stored) => stored.document), slug: row.key });
        }
        const last = page.value.at(-1);
        if (last === undefined || page.value.length < LIST_PAGE_ROWS) {
          return ok(cards);
        }
        afterKey = last.key;
      }
    },
    pin: async ({ home, card }) =>
      (await register.insertIfAbsent({ document: card, home, key: card.slug })).map(() => undefined),
    read: async ({ home, slug }) => {
      const row = await register.get({ home, key: slug });
      if (row.isErr()) {
        return err(row.error);
      }
      if (row.value === undefined) {
        return err(TriageCardErrors.notPinned({ slug }));
      }
      return ok(row.value.document);
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port the Gmail triage verbs are handed at their composition root
 */
export function triageCardPort(): TriageCardPort {
  return triageCardPortOver({
    register: keyedRegister({
      seams: productionKeyedRegisterSeams({ ...triageCardDomainSeams(), register: "gmail-triage-cards" }),
    }),
  });
}
