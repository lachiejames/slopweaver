/**
 * One turn's words in the conversation history (`StageHistory.tsx`), split from it to keep it under the line cap.
 *
 * - **The voice's** render as light Markdown through the console's one renderer (`MessageResponse`: no remote media,
 *   the measured code themes), drawn while they are still arriving, a line break inside a paragraph kept.
 * - **The owner's** are literal, their own line breaks kept: whole, or — a finished turn long enough to fold — its
 *   opening and its close, at most two lines each, with an ellipsis at the gap; a click opens it whole and a second
 *   folds it back.
 * - **A finished message of the owner's that carried files** draws the words they typed, then the files as tiles
 *   (`SentMessengerAttachments.tsx`), never each file's `[Attached: …]` line, which still reaches the voice and the call
 *   file unchanged (`site/lib/sentMessengerAttachment.ts`). Only the words fold, so the files stay in view and a short
 *   message is never folded for the length of its lines.
 */
import type { ReactElement } from "react";

import { sentMessageOf } from "../../lib/sentMessengerAttachment";
import { foldOf, type HeardSegment } from "../../lib/voiceTranscript";
import { MessageResponse } from "../ai-elements/message";
import { SentMessengerAttachments } from "./SentMessengerAttachments";

/** A folded turn of the owner's: the whole bubble is the control that opens it, in the bubble's own ink. */
const FOLD =
  "block cursor-pointer whitespace-pre-wrap border-0 bg-transparent p-0 text-left text-inherit focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary";

/** The owner's words whole: exactly as written, their own line breaks kept. */
const OWNER_WORDS = "whitespace-pre-wrap";

/**
 * A voice turn's rendered reply, set for a bubble rather than a page: tight paragraph and list spacing, list markers
 * drawn (the reset removes them), a line break inside a paragraph kept, and links in the bubble's own ink, underlined,
 * so no colour is added that the contrast tests do not measure. Static, since `MessageResponse` re-renders only on its
 * words and whether they are still arriving.
 */
const REPLY =
  "[&_p]:my-[0.45rem] [&_p]:whitespace-pre-wrap [&_ul]:my-[0.45rem] [&_ul]:list-disc [&_ul]:pl-[1.2rem] [&_ol]:my-[0.45rem] [&_ol]:list-decimal [&_ol]:pl-[1.4rem] [&_li]:my-[0.15rem] [&_a]:text-inherit [&_a]:underline [&_strong]:font-semibold";

/**
 * One turn's words, and a finished owner message's files under them.
 *
 * @param id the turn's id, what a fold is kept open by
 * @param text the turn's words as recorded
 * @param arriving whether the words are still arriving, so a half-written list or emphasis is drawn as it will end
 * @param folds whether a long turn may fold: a finished turn of the owner's
 * @param opened the folded turns the owner has opened
 * @param onToggle opens or folds one turn, given the bubble it sits in
 * @returns the words
 */
export function StageTurnWords({
  id,
  text,
  who,
  arriving,
  folds,
  opened,
  onToggle,
}: {
  id: string;
  text: string;
  who: HeardSegment["who"];
  arriving: boolean;
  folds: boolean;
  opened: ReadonlySet<string>;
  onToggle: (turn: { id: string; from: HTMLElement }) => void;
}): ReactElement {
  if (who !== "owner") {
    return (
      <MessageResponse className={REPLY} isAnimating={arriving}>
        {text}
      </MessageResponse>
    );
  }
  if (arriving) {
    return <span className={OWNER_WORDS}>{text}</span>;
  }
  const { words, attachments } = sentMessageOf({ text });
  let files: ReactElement | null = null;
  if (attachments.length > 0) {
    files = <SentMessengerAttachments attachments={attachments} />;
  }
  return (
    <>
      <OwnerWords id={id} words={words} folds={folds} opened={opened} onToggle={onToggle} />
      {files}
    </>
  );
}

/**
 * The owner's words: none for a message of files alone, whole, or folded to where they started and where they landed.
 *
 * @returns the words, or nothing
 */
function OwnerWords({
  id,
  words,
  folds,
  opened,
  onToggle,
}: {
  id: string;
  words: string;
  folds: boolean;
  opened: ReadonlySet<string>;
  onToggle: (turn: { id: string; from: HTMLElement }) => void;
}): ReactElement | null {
  if (words === "") {
    return null;
  }
  const fold = foldOf({ text: words });
  if (!folds || fold.kind === "whole") {
    return <span className={OWNER_WORDS}>{words}</span>;
  }
  const open = opened.has(id);
  let shown = (
    <>
      <span className="line-clamp-2">{fold.head} …</span>
      <span className="flex max-h-[2lh] flex-col justify-end overflow-hidden">
        <span>… {fold.tail}</span>
      </span>
    </>
  );
  let title = "show all of what you said";
  if (open) {
    shown = <>{words}</>;
    title = "fold it back to where you started and where you landed";
  }
  return (
    <button
      type="button"
      className={FOLD}
      aria-expanded={open}
      title={title}
      onClick={(event) => {
        // The turn's whole bubble, not this button inset in its padding, is what is in or out of view.
        const turn = event.currentTarget.closest("li");
        if (turn !== null) {
          onToggle({ from: turn, id });
        }
      }}
    >
      {shown}
    </button>
  );
}
