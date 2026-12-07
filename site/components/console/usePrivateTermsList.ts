"use client";

/*
 * The owner's whole current private-words list, read through `app/api/private-terms` off the owner's own store once
 * when the card asking for it opens. Nothing polls and nothing is kept outside this hook's state: no module cache, no
 * browser cache, no saved reading. Reopening the card reads it again. A failed read is one fixed sentence.
 */

import { useEffect, useState } from "react";
import { CONSOLE_READ_HEADER, CONSOLE_READ_VALUE } from "../../lib/consoleRead";
import type { PrivateTermRowView } from "../../lib/privateTermFile";
import { type PrivateTermsListUnavailable, privateTermsListAnswerOf } from "../../lib/privateTermsList";

/** The card's view of the one read. */
export type PrivateTermsListState =
  | { readonly phase: "loading" }
  | { readonly phase: "not-read" }
  | { readonly phase: "unavailable"; readonly reason: PrivateTermsListUnavailable }
  | { readonly phase: "ready"; readonly items: readonly PrivateTermRowView[] };

/**
 * Read the current list once per mount.
 *
 * @returns the read as it stands
 */
export function usePrivateTermsList(): PrivateTermsListState {
  const [state, setState] = useState<PrivateTermsListState>({ phase: "loading" });
  useEffect(() => {
    const control = new AbortController();
    const read = async (): Promise<void> => {
      let next: PrivateTermsListState = { phase: "not-read" };
      try {
        const response = await fetch("/api/private-terms", {
          cache: "no-store",
          headers: { [CONSOLE_READ_HEADER]: CONSOLE_READ_VALUE },
          signal: control.signal,
        });
        const answer = privateTermsListAnswerOf({ body: await response.json() });
        if (answer?.kind === "read") {
          next = { items: answer.items, phase: "ready" };
        } else if (answer?.kind === "unavailable") {
          next = { phase: "unavailable", reason: answer.reason };
        }
      } catch {
        next = { phase: "not-read" };
      }
      if (!control.signal.aborted) {
        setState(next);
      }
    };
    void read();
    return () => {
      control.abort();
    };
  }, []);
  return state;
}
