"use client";

import { type ReactElement, useEffect, useRef, useState } from "react";

import { STORE_SEARCH_QUERY_MAX, storeSearchQueryWhy } from "../../lib/storeReadVerbs";
import {
  decodeStoreSearch,
  type StoreSearchScope as Scope,
  type StoreSearchDocument,
  type StoreSearchGroup,
} from "../../lib/storeSearchDocument";
import { searchAnswersBox, storeSearchView } from "../../lib/storeSearchResults";
import { SpinnerBlock } from "../ui/spinner";
import { BUTTON } from "./controls";
import { type Reading, readingOf, readStore, StoreFailure } from "./StoreRowsView";

/** The scopes in the order the select offers them, with the words it shows. */
const SCOPE_WORDS: readonly { readonly scope: Scope; readonly words: string }[] = [
  { scope: "all", words: "Every table" },
  { scope: "indexed", words: "Indexed tables only" },
];

/** The box and the select, matching the rail's table-name box. */
const FIELD =
  "rounded-[6px] border border-solid border-border bg-(--c-panel) px-2 py-[0.25rem] text-[0.78rem] text-foreground outline-none focus:border-ring";

/**
 * One table's hits: its name and how it was searched, then each hit as a button carrying the column it matched in and
 * the snippet, the match marked. Text nodes only, so a stored value is never read as markup.
 *
 * @returns the group
 */
function SearchGroup({
  group,
  onOpen,
}: {
  group: StoreSearchGroup;
  onOpen: (hit: { readonly table: string; readonly locator: string }) => void;
}): ReactElement {
  let how = "plain text match";
  if (group.method === "ranked") {
    how = "indexed, ranked";
  }
  return (
    <li className="flex flex-col gap-1">
      <p className="m-0 text-[0.7rem] text-muted-foreground">
        <span className="font-mono font-semibold text-foreground">{group.table}</span> · {how}
      </p>
      <ul className="m-0 flex list-none flex-col gap-px p-0">
        {group.hits.map((hit) => (
          <li key={hit.locator}>
            <button
              type="button"
              onClick={() => {
                onOpen({ locator: hit.locator, table: group.token });
              }}
              className="flex w-full cursor-pointer flex-col gap-[0.1rem] rounded-[6px] border-0 bg-transparent px-2 py-[0.3rem] text-left text-[0.75rem] text-foreground hover:bg-muted"
            >
              {hit.snippet === null ? (
                <span className="text-muted-foreground italic">every column it could show is empty or withheld</span>
              ) : (
                <>
                  <span className="font-mono text-[0.68rem] text-muted-foreground">{hit.snippet.column}</span>
                  <span className="line-clamp-3 break-words">
                    {hit.snippet.before}
                    {hit.snippet.match !== "" && (
                      <mark className="rounded-[3px] bg-primary/10 text-foreground underline decoration-primary underline-offset-2">
                        {hit.snippet.match}
                      </mark>
                    )}
                    {hit.snippet.after}
                  </span>
                </>
              )}
            </button>
          </li>
        ))}
      </ul>
      {group.more && <p className="m-0 px-2 text-[0.68rem] text-muted-foreground">more matched; narrow the search</p>}
    </li>
  );
}

/**
 * One search's answer: how much was found and searched, the ranked groups, the plain groups behind one "show", and
 * every table that was not searched, named.
 *
 * @returns the results
 */
function SearchResults({
  document,
  onOpen,
}: {
  document: StoreSearchDocument;
  onOpen: (hit: { readonly table: string; readonly locator: string }) => void;
}): ReactElement {
  const [showPlain, setShowPlain] = useState(false);
  const view = storeSearchView({ document });
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-[0.7rem] text-muted-foreground">{view.summary}</p>
      {view.ranked.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {view.ranked.map((group) => (
            <SearchGroup key={group.token} group={group} onOpen={onOpen} />
          ))}
        </ul>
      )}
      {view.plainWords !== null && (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-[0.7rem] text-muted-foreground">
            other tables · plain text match, slower, capped
            <br />
            {view.plainWords} ·{" "}
            <button
              type="button"
              aria-expanded={showPlain}
              className="cursor-pointer border-0 bg-transparent p-0 text-[0.7rem] text-primary underline"
              onClick={() => {
                setShowPlain(!showPlain);
              }}
            >
              {showPlain ? "hide" : "show"}
            </button>
          </p>
          {showPlain && (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {view.plain.map((group) => (
                <SearchGroup key={group.token} group={group} onOpen={onOpen} />
              ))}
            </ul>
          )}
        </div>
      )}
      {view.unsearched.length > 0 && (
        <details className="text-[0.7rem] text-muted-foreground">
          <summary className="cursor-pointer">{String(view.unsearched.length)} not searched</summary>
          <ul className="m-0 list-none p-0">
            {view.unsearched.map((line) => (
              <li key={line} className="font-mono">
                {line}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * The Store page's search across every table, above the table list: a box submitted with Enter or Search — never per
 * keystroke, since each search starts the verb — and a scope. Tables carrying a `tsvector` column are searched by
 * relevance and shown first; with Every table, the rest get a slower, capped plain text match, folded behind "show".
 * A hit opens its table with that row in the panel. The box is one of the console's named search boxes
 * (`site/__tests__/unit/textInputs.test.ts`): its words go only to the read-only `store search`, by POST, never into a
 * web address. An answer to a search the box has since replaced is dropped.
 *
 * @param onOpenHit what clicking a hit does, given its table token and row locator
 * @returns the search panel
 */
export function StoreSearch({
  onOpenHit,
}: {
  onOpenHit: (hit: { readonly table: string; readonly locator: string }) => void;
}): ReactElement {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const [asked, setAsked] = useState<{ readonly id: number; readonly query: string; readonly scope: Scope } | null>(
    null,
  );
  const [answer, setAnswer] = useState<{ readonly id: number; readonly reading: Reading<StoreSearchDocument> } | null>(
    null,
  );
  const nextId = useRef(0);

  useEffect(() => {
    if (asked === null) {
      return undefined;
    }
    const control = new AbortController();
    const load = async (): Promise<void> => {
      const response = await readStore({
        body: { query: asked.query, scope: asked.scope },
        signal: control.signal,
        slug: "search",
      });
      if (control.signal.aborted) {
        return;
      }
      setAnswer({ id: asked.id, reading: readingOf({ decode: decodeStoreSearch, response }) });
    };
    void load();
    return () => {
      control.abort();
    };
  }, [asked]);

  let reading: Reading<StoreSearchDocument> | null = null;
  // An answer is drawn only while the box still asks exactly what it answers: an edit, a native clear or a new scope
  // drops it, so a superseded search never reads as the current one.
  if (asked !== null && searchAnswersBox({ asked, query, scope })) {
    reading = { phase: "loading" };
    if (answer !== null && answer.id === asked.id) {
      reading = answer.reading;
    }
  }

  return (
    <section aria-label="search every table" className="flex flex-col gap-2">
      <form
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          const why = storeSearchQueryWhy({ value: query });
          if (why !== undefined) {
            setRefusal(why);
            return;
          }
          setRefusal(undefined);
          nextId.current += 1;
          setAsked({ id: nextId.current, query, scope });
        }}
      >
        <input
          type="search"
          aria-label="search every table"
          placeholder="search every table"
          autoComplete="off"
          spellCheck={false}
          maxLength={STORE_SEARCH_QUERY_MAX}
          className={`${FIELD} font-mono`}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <div className="flex items-center gap-1">
          <select
            aria-label="search scope"
            className={`${FIELD} min-w-0 flex-1`}
            value={scope}
            onChange={(event) => {
              const chosen = SCOPE_WORDS.find((one) => one.scope === event.target.value);
              if (chosen !== undefined) {
                setScope(chosen.scope);
              }
            }}
          >
            {SCOPE_WORDS.map((one) => (
              <option key={one.scope} value={one.scope}>
                {one.words}
              </option>
            ))}
          </select>
          <button type="submit" className={`${BUTTON} px-2 py-[0.25rem] text-[0.75rem]`}>
            Search
          </button>
          {asked !== null && (
            <button
              type="button"
              className={`${BUTTON} px-2 py-[0.25rem] text-[0.75rem]`}
              onClick={() => {
                setAsked(null);
                setAnswer(null);
              }}
            >
              Clear
            </button>
          )}
        </div>
        {refusal !== undefined && (
          <p role="alert" className="m-0 text-[0.72rem] text-warning">
            {refusal}
          </p>
        )}
      </form>
      {reading !== null && reading.phase === "loading" && <SpinnerBlock label="every table" className="py-3" />}
      {reading !== null && reading.phase === "failed" && (
        <StoreFailure verb="slopweaver store search" why={reading.why} />
      )}
      {asked !== null && reading !== null && reading.phase === "ready" && (
        <SearchResults key={asked.id} document={reading.document} onOpen={onOpenHit} />
      )}
    </section>
  );
}
