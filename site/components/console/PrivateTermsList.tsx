"use client";

/**
 * The owner's whole current private-words list, drawn on a Queue card carrying `private-terms:list`, read-only.
 *
 * Each row shows its safe name (`pt-…`, or `line-<n>` before the file's first edit), its word, class, case, what the
 * owner said it means and where it is fine. The words are folded behind a count until the owner opens them, so an
 * open card on a shared screen shows none. They are read from the owner's own machine when the card opens
 * (`./usePrivateTermsList.ts`) and held only in this component's state. The owner answers by row name, never by
 * repeating a word, and a change is proposed and confirmed on a proposal card; nothing here writes.
 */
import type { ReactElement } from "react";

import type { PrivateTermRowView } from "../../lib/privateTermFile";
import type { PrivateTermsListUnavailable } from "../../lib/privateTermsList";
import { Spinner } from "../ui/spinner";
import { usePrivateTermsList } from "./usePrivateTermsList";

/** What each closed reason means to the owner. No reason carries a word. */
const UNAVAILABLE_WORDS: Readonly<Record<PrivateTermsListUnavailable, string>> = {
  absent: "there is no private words list on this machine yet",
  linked: "the list's file is a link, so it is not read",
  malformed: "the list does not load as written, so none of it is shown rather than part of it",
  unreadable: "the list's file could not be read",
};

/** One row, read-only. */
function Row({ row }: { row: PrivateTermRowView }): ReactElement {
  let meaning = "not recorded, so a match is refused outright";
  if (row.meaning !== null) {
    meaning = row.meaning;
  }
  let allowedWhere = "nowhere";
  if (row.allowedWhere !== null) {
    allowedWhere = row.allowedWhere;
  }
  return (
    <li className="grid gap-[0.2rem]" data-private-term={row.termId}>
      <div>
        <code className="font-semibold">{row.pattern}</code>{" "}
        <span className="text-muted-foreground">
          ({row.className}, {row.caseInsensitive ? "any case" : "this case only"}) · {row.termId}
        </span>
      </div>
      <div className="text-[0.84rem] text-muted-foreground">
        means: {meaning}; fine in: {allowedWhere}
      </div>
    </li>
  );
}

/**
 * The whole list, as the `<dt>`/`<dd>` pair it brings to the card's own list.
 *
 * @returns the pair
 */
export function PrivateTermsList(): ReactElement {
  const reading = usePrivateTermsList();
  let body: ReactElement;
  if (reading.phase === "loading") {
    body = <Spinner label="the list, from this machine" size="sm" />;
  } else if (reading.phase === "not-read") {
    body = (
      <span className="text-muted-foreground">
        the list did not read from this machine; reopen the card to try again
      </span>
    );
  } else if (reading.phase === "unavailable") {
    body = <span className="text-muted-foreground">{UNAVAILABLE_WORDS[reading.reason]}</span>;
  } else {
    body = (
      <details>
        <summary className="cursor-pointer">
          {reading.items.length} private words, as of when this card opened; open to read them
        </summary>
        <ol className="m-0 mt-[0.5rem] grid list-decimal gap-[0.6rem] pl-[1.2rem]">
          {reading.items.map((row) => (
            <Row key={row.termId} row={row} />
          ))}
        </ol>
        <p className="mt-[0.5rem] text-[0.84rem] text-muted-foreground">
          To change one, name it by its pt- name rather than the word.
        </p>
      </details>
    );
  }
  return (
    <>
      <dt>private words</dt>
      <dd data-private-terms-list="">{body}</dd>
    </>
  );
}
