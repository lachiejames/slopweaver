/**
 * What `/api/private-terms` answers, shared by the route that reads the owner's whole current private-words list
 * (`./privateTermsListRead.ts`) and the card that shows it (`../components/console/PrivateTermsList.tsx`).
 *
 * A Queue card asks for the list by carrying the fixed token {@link PRIVATE_TERMS_LIST_TOKEN} in its text. The token
 * names no row and no word: it always means "the list as it is when this card opens", so a card can never show a word
 * the store no longer holds, and nothing private enters the card, the row, the URL or a reading. The words come from
 * the owner's own machine into the open card's state and go nowhere else. The list is read-only: an edit the owner
 * asks for is proposed by `slopweaver private-terms remove` or `narrow` and answered on a proposal card.
 *
 * Pure: texts or a body in, a boolean or a checked answer out.
 */
import type { PrivateTermRowView } from "./privateTermFile";

/** The exact token a Queue card carries to draw the whole current list. */
export const PRIVATE_TERMS_LIST_TOKEN = "private-terms:list";

/** The token inside prose, whole: no letter, digit or hyphen either side. */
const TOKEN_IN_TEXT = /(?<![A-Za-z0-9-])private-terms:list(?![A-Za-z0-9-])/u;

/** Every reason the list is not drawn. Closed, so a reason can never carry a word. */
export const PRIVATE_TERMS_LIST_UNAVAILABLE = ["absent", "linked", "unreadable", "malformed"] as const;

/** One reason from {@link PRIVATE_TERMS_LIST_UNAVAILABLE}. */
export type PrivateTermsListUnavailable = (typeof PRIVATE_TERMS_LIST_UNAVAILABLE)[number];

/** What the store read gives the route: the rows in file order, or why there are none to draw. */
export type PrivateTermsListRead =
  | { readonly kind: "read"; readonly items: readonly PrivateTermRowView[] }
  | { readonly kind: "unavailable"; readonly reason: PrivateTermsListUnavailable };

/** The route's answer: the read, or why the request was refused. */
export type PrivateTermsListAnswer =
  PrivateTermsListRead | { readonly kind: "refused"; readonly reason: "not-the-console" | "bad-request" };

/**
 * Whether any of a card's texts carries the list token, whole.
 *
 * @param texts the card's fields; an absent field is skipped
 * @returns true when the card asks for the list
 */
export function privateTermsListRequestedIn({ texts }: { texts: readonly (string | undefined)[] }): boolean {
  return texts.some((text) => text !== undefined && TOKEN_IN_TEXT.test(text));
}

/**
 * Whether a request's query is the one the card sends: none at all. A parameter of any name is refused, so no caller
 * can put a word in the URL this route is reached by.
 *
 * @param params the request's search parameters
 * @returns true when there are none
 */
export function privateTermsListRequestValid({ params }: { params: URLSearchParams }): boolean {
  return [...params.keys()].length === 0;
}

/** A plain object, so its fields can be read by name. */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A string, or `null` read as absent. */
function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/** One row's fields, every one checked, and nothing else carried. */
function rowOf({ value }: { value: unknown }): PrivateTermRowView | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const { allowedWhere, caseInsensitive, className, meaning, pattern, termId } = value;
  const textsKnown =
    typeof termId === "string" &&
    typeof className === "string" &&
    typeof pattern === "string" &&
    isNullableString(meaning) &&
    isNullableString(allowedWhere);
  if (!textsKnown || typeof caseInsensitive !== "boolean") {
    return undefined;
  }
  return { allowedWhere, caseInsensitive, className, meaning, pattern, termId };
}

/** One closed reason. */
function isReason(value: unknown): value is PrivateTermsListUnavailable {
  return PRIVATE_TERMS_LIST_UNAVAILABLE.some((reason) => reason === value);
}

/**
 * Check the route's body: every row of a known shape, no id twice, or one closed reason. Anything else is `undefined`,
 * which the card draws as not read, never partly.
 *
 * @param body the parsed JSON body
 * @returns the read, or `undefined` when the body is not exactly one
 */
export function privateTermsListAnswerOf({ body }: { body: unknown }): PrivateTermsListRead | undefined {
  if (!isObject(body)) {
    return undefined;
  }
  if (body["kind"] === "unavailable") {
    const reason = body["reason"];
    return isReason(reason) ? { kind: "unavailable", reason } : undefined;
  }
  if (body["kind"] !== "read" || !Array.isArray(body["items"])) {
    return undefined;
  }
  const raw: readonly unknown[] = body["items"];
  const items: PrivateTermRowView[] = [];
  for (const value of raw) {
    const row = rowOf({ value });
    if (row === undefined || items.some((earlier) => earlier.termId === row.termId)) {
      return undefined;
    }
    items.push(row);
  }
  return { items, kind: "read" };
}
