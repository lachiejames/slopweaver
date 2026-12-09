/**
 * Why the browser break-glass grants could not be read from, or recorded into, the store. Its own union, per
 * `.claude/rules/error-handling.md`: every `browser` verb that consults a waiver, and `browser break-glass` itself,
 * refuses on each of these before it touches a page or claims a grant was recorded.
 */
import type { StoreStepFailure } from "../store/registerImport.js";

/** The store could not be opened or a statement failed — which waivers this session holds is UNKNOWN, never "none". */
export interface BrowserBreakGlassStoreUnavailableError {
  readonly code: "BROWSER_BREAK_GLASS_STORE_UNAVAILABLE";
  readonly message: string;
}

/** The retired journal is there and would not read, so its one-time import cannot happen. */
export interface BrowserBreakGlassImportUnreadableError {
  readonly code: "BROWSER_BREAK_GLASS_IMPORT_UNREADABLE";
  readonly message: string;
  readonly path: string;
}

/** A stored row is not a whole grant — corrupt, never read as one fewer waiver. */
export interface BrowserBreakGlassStoredInvalidError {
  readonly code: "BROWSER_BREAK_GLASS_STORED_INVALID";
  readonly message: string;
  readonly sequence: number;
}

/** Every way the break-glass grants refuse. */
export type BrowserBreakGlassError =
  BrowserBreakGlassStoreUnavailableError | BrowserBreakGlassImportUnreadableError | BrowserBreakGlassStoredInvalidError;

/** Constructors for {@link BrowserBreakGlassError}. The only place one is built. */
export const BrowserBreakGlassErrors = {
  importUnreadable: ({ path, reason }: { path: string; reason: string }): BrowserBreakGlassImportUnreadableError => ({
    code: "BROWSER_BREAK_GLASS_IMPORT_UNREADABLE",
    message:
      `the browser break-glass grants moved into the store and ${path} must be imported once, but it could not be ` +
      `read: ${reason} — nothing was imported, so which waivers stand is UNKNOWN`,
    path,
  }),
  storedInvalid: ({ sequence }: { sequence: number }): BrowserBreakGlassStoredInvalidError => ({
    code: "BROWSER_BREAK_GLASS_STORED_INVALID",
    message:
      `browser_break_glass_grant row ${String(sequence)} is not a whole grant (a session, a reason and two instants), ` +
      "so no waiver can be judged against the rows it sits among",
    sequence,
  }),
  storeUnavailable: ({ doing, reason }: StoreStepFailure): BrowserBreakGlassStoreUnavailableError => ({
    code: "BROWSER_BREAK_GLASS_STORE_UNAVAILABLE",
    message:
      `the browser break-glass grants live in the store, and the store could not ${doing}, so which waivers stand ` +
      `is UNKNOWN (\`slopweaver store status\` says what the store is doing). The store said: ${reason}`,
  }),
} as const;
