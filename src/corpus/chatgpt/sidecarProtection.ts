/**
 * The protect-list judgment every small ChatGPT sidecar file asks before it is touched: the archive index, the
 * held-export verification index, the export and live as-of stamps, and the live-sync listing carry.
 *
 * Each of those is one file beside a store, read and rewritten whole, and used to take only its root — so no entry on
 * the owner's protect list was ever asked about it. The judged path is the FINAL file, never `writeFileAtomic`'s
 * temporary sibling: that name carries a UUID minted at write time, so no entry can name it, and a sibling is never at or
 * under its final path (`../../protectedPaths/decide.ts`'s `isAtOrUnder`), so an entry covering it covers the final
 * path too. The refusal lines are the judge's own (`../bronzeProtection.ts`), and each caller maps them into its own
 * domain's protected error, so a refusal is never read as an absent file, a cache miss or a success.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { OwnerProtectionResolver } from "../bronzeProtection.js";
import { type CorpusAccess, preflightCorpusAccesses } from "../corpusAccessGuard.js";

/**
 * Judge every access to one sidecar file against the owner's protect list, before any of them happens.
 *
 * @param accesses the reads and writes the operation will make of `path`, in the order it makes them
 * @param what the file as a refusal names it, such as "the ChatGPT archive index"
 * @param home the Slopweaver home whose registries apply, beside the account's own default
 * @param protection an injected resolver, which a test supplies so it never reads the owner's own registry
 * @returns nothing when every access is allowed, or the judge's refusal lines
 */
export function judgeChatgptSidecar({
  path,
  accesses,
  what,
  home,
  protection,
}: {
  path: string;
  accesses: readonly ("read" | "write")[];
  what: string;
  home: string;
  protection: OwnerProtectionResolver | undefined;
}): Result<void> {
  const judged = preflightCorpusAccesses({
    accesses: accesses.map((access): CorpusAccess => ({ access, path })),
    home,
    // `refusing to read and write the ChatGPT archive index: it would read <path>, which …` — the path is the judge's.
    operation: { target: what, verb: accesses.join(" and ") },
    protection,
  });
  return judged.isErr() ? err(judged.error) : ok(undefined);
}
