"use client";

/**
 * One item of the running list's tray (`./RunningListTray.tsx`): who left it and when, its label, its text in a box,
 * the copy icon at the box's top right and, on a voice or fleet item, a remove control at the end of its line. The
 * owner's own items carry no remove control and are never removed.
 *
 * The voice's items are drawn the way Slack will show them and copy formatted (`../../lib/runningListCopy.ts`); the
 * owner's and the fleet's are plain text and copy as written. A long voice message folds where the voice folded it:
 * the head at once, the rest behind a closed, native "Show more" disclosure, which the keyboard and a screen reader
 * open with nothing added, a code fence read across the fold. The copy is always the WHOLE message, open or not. The
 * icon turns to a tick only once the clipboard write resolved; a browser that refuses it gets the item's text selected
 * instead, so ⌘C still takes it. A removal the route refused or could not confirm says why under the item's line.
 */
import { Check, Copy, X } from "lucide-react";
import { type ReactElement, useRef, useState } from "react";

import { ageOf } from "../../lib/ageOf";
import { OWNER_ORIGIN, type RunningListItem } from "../../lib/runningList";
import { copyHtmlOf, runningListItemLines } from "../../lib/runningListCopy";
import { runningListWho } from "../../lib/runningListDraw";
import type { FencedLine } from "../../lib/slackEmoji";
import type { MentionLabels } from "../../lib/slackMrkdwn";
import { useCopyReceipt } from "../console/CopyBlock";
import { PlainWhy } from "../console/RawFold";
import { MrkdwnSegments } from "../console/SlackActionPreview";
import type { RunningListState } from "./useRunningList";

/** A round icon control, the call card's own size, quieter: the tray's add button and each item's controls. */
export const RUNNING_LIST_ICON =
  "grid size-[1.6rem] shrink-0 cursor-pointer place-items-center rounded-full border-0 bg-transparent text-muted-foreground hover:bg-(--c-panel) hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-default disabled:opacity-40";

/**
 * One item of the list.
 *
 * @param labels the names a mention chip reads
 * @param remove the removal a voice or fleet item's control calls
 * @returns the item's row
 */
export function RunningListEntry({
  item,
  labels,
  remove,
}: {
  item: RunningListItem;
  labels: MentionLabels;
  remove: RunningListState["remove"];
}): ReactElement {
  const shown = useRef<HTMLDivElement>(null);
  const formatted = item.origin === "voice";
  const removable = item.origin !== OWNER_ORIGIN;
  const [removing, setRemoving] = useState(false);
  const [notRemoved, setNotRemoved] = useState<string | undefined>(undefined);
  const removeThis = async (): Promise<void> => {
    if (removing) {
      return;
    }
    setRemoving(true);
    setNotRemoved(undefined);
    const why = await remove({ seq: item.seq });
    setRemoving(false);
    setNotRemoved(why);
  };
  const removeLabel = `remove #${String(item.seq)} from the running list`;
  const write = async (): Promise<void> => {
    if (!formatted) {
      await navigator.clipboard.writeText(item.text);
      return;
    }
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([copyHtmlOf({ labels, text: item.text })], { type: "text/html" }),
        "text/plain": new Blob([item.text], { type: "text/plain" }),
      }),
    ]);
  };
  const { copy, state } = useCopyReceipt({ node: shown, write });
  let word = "copy";
  if (state === "copied") {
    word = "copied";
  } else if (state === "refused") {
    word = "selected, press ⌘C";
  }
  return (
    <li className="grid min-w-0 gap-[0.3rem]" data-origin={item.origin}>
      <span className="flex min-w-0 gap-[0.4rem] text-[0.72rem] text-muted-foreground">
        <span className="shrink-0">{runningListWho({ item })}</span>
        <span aria-hidden="true">·</span>
        <time className="shrink-0" dateTime={item.atIso} title={item.atIso}>
          {ageOf({ iso: item.atIso })}
        </time>
        {item.label === undefined ? null : (
          <>
            <span aria-hidden="true">·</span>
            <span className="min-w-0 truncate">{item.label}</span>
          </>
        )}
        {removable ? (
          <button
            type="button"
            className={`${RUNNING_LIST_ICON} ml-auto size-[1.2rem]`}
            aria-label={removeLabel}
            title={removeLabel}
            disabled={removing}
            onClick={() => {
              void removeThis();
            }}
          >
            <X aria-hidden="true" className="size-[0.75rem]" />
          </button>
        ) : null}
      </span>
      {notRemoved === undefined ? null : (
        // A `div`, so the refusal's raw message folds under its plain line rather than leading.
        <div className="m-0 text-[0.72rem] text-danger" role="alert">
          Not removed: <PlainWhy why={notRemoved} />
        </div>
      )}
      <div className="relative min-w-0 rounded-[8px] border border-solid sw-glass-control text-[0.8rem] leading-[1.5]">
        <div ref={shown} className="min-w-0 py-[0.5rem] pr-[2.2rem] pl-[0.7rem]">
          {formatted ? (
            <Formatted item={item} labels={labels} />
          ) : (
            <p className="m-0 wrap-anywhere whitespace-pre-wrap">{item.text}</p>
          )}
        </div>
        <button
          type="button"
          className={`${RUNNING_LIST_ICON} absolute top-[0.25rem] right-[0.25rem] data-[state=copied]:text-primary`}
          aria-label={word}
          title={word}
          aria-live="polite"
          data-state={state}
          onClick={() => {
            void copy();
          }}
        >
          {state === "copied" ? (
            <Check aria-hidden="true" className="size-[0.9rem]" />
          ) : (
            <Copy aria-hidden="true" className="size-[0.9rem]" />
          )}
        </button>
      </div>
    </li>
  );
}

/** One stretch of a message, a paragraph per line, its fences already read over the whole message. */
function MrkdwnLines({ lines, labels }: { lines: readonly FencedLine[]; labels: MentionLabels }): ReactElement {
  return (
    <>
      {lines.map(({ segments }, index) => (
        // eslint-disable-next-line react/no-array-index-key -- a message's lines have no id; the index IS the line
        <p key={index} className="m-0 min-h-[1.2em] wrap-anywhere">
          <MrkdwnSegments labels={labels} segments={segments} inert />
        </p>
      ))}
    </>
  );
}

/** The voice's message, drawn the way Slack will show it: its head, and its fold behind "Show more" when it has one. */
function Formatted({ item, labels }: { item: RunningListItem; labels: MentionLabels }): ReactElement {
  const { head, fold } = runningListItemLines({ item });
  if (fold === undefined) {
    return (
      <div>
        <MrkdwnLines lines={head} labels={labels} />
      </div>
    );
  }
  return (
    <div>
      <MrkdwnLines lines={head} labels={labels} />
      <details className="group/fold" data-fold="below">
        <summary className="w-fit cursor-pointer list-none text-[0.75rem] text-muted-foreground underline-offset-2 hover:underline [&::-webkit-details-marker]:hidden">
          <span className="group-open/fold:hidden">Show more</span>
          <span className="hidden group-open/fold:inline">Show less</span>
        </summary>
        <MrkdwnLines lines={fold} labels={labels} />
      </details>
    </div>
  );
}
