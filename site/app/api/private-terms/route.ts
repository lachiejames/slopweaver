import { NextResponse } from "next/server";
import { consoleHome } from "../../../lib/consoleHome";
import { refuseUnlessConsoleRead } from "../../../lib/consoleRead";
import { type PrivateTermsListAnswer, privateTermsListRequestValid } from "../../../lib/privateTermsList";
import { readPrivateTermsList } from "../../../lib/privateTermsListRead";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Never kept by the browser, a proxy or Next itself: the body is the owner's private words. */
const NO_STORE = { "cache-control": "no-store" } as const;

/**
 * The owner's whole current private-words list, read off this machine's store for the one open Queue card carrying
 * `private-terms:list`. Only the console's own window gets an answer (`refuseUnlessConsoleRead`: a loopback Host, the
 * console's header, a same-origin fetch), and a request carrying any query is refused, so no word can ride the URL.
 * A refusal is one fixed word, and nothing here logs, spawns or writes.
 *
 * @returns every row in file order, the closed reason none is drawn, or why the request was refused
 */
export function GET(request: Request): NextResponse<PrivateTermsListAnswer> {
  if (refuseUnlessConsoleRead({ request }) !== undefined) {
    return NextResponse.json({ kind: "refused", reason: "not-the-console" }, { headers: NO_STORE, status: 403 });
  }
  if (!privateTermsListRequestValid({ params: new URL(request.url).searchParams })) {
    return NextResponse.json({ kind: "refused", reason: "bad-request" }, { headers: NO_STORE, status: 400 });
  }
  return NextResponse.json(readPrivateTermsList({ home: consoleHome() }), { headers: NO_STORE });
}
