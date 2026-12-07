/**
 * The files a sent owner message carried, under its words in the bubble: the same tile they had in the box before the
 * send (`MessengerAttachments.tsx`), less the X and the spinner. The owner's measured complaint: files looked good
 * before the send and like a block of text after it, the bubble drawing each file's `[Attached: …]` line verbatim.
 *
 * A picture draws itself from the console (`/api/talk/attachment/<id>/<name>`, `site/lib/talkAttachmentServe.ts`) and,
 * once drawn, opens full size in the console's preview modal on a plain click, a new tab on any other — the way a
 * Slack draft's picture opens on the Queue. One the console cannot draw, or a text file, is the file's icon, its name
 * and its size, never a broken picture.
 */
import { FileText } from "lucide-react";
import { type ReactElement, useState } from "react";

import type { Preview } from "../../lib/previewModal";
import type { SentAttachment } from "../../lib/sentMessengerAttachment";
import { usePreviewModal } from "../console/PreviewModal";
import { ATTACHMENT_THUMB, ATTACHMENT_TILE } from "./MessengerAttachments";

/**
 * Every file one sent message carried, as a wrapping row of tiles.
 *
 * @param attachments the files, in the owner's order
 * @returns the row
 */
export function SentMessengerAttachments({ attachments }: { attachments: readonly SentAttachment[] }): ReactElement {
  return (
    <ul aria-label="files sent" className="m-0 mt-[0.4rem] flex list-none flex-wrap gap-2 p-0">
      {attachments.map((file, index) => (
        <SentTile key={`${String(index)}:${file.name}`} file={file} />
      ))}
    </ul>
  );
}

/**
 * One sent file: a picture's thumbnail that opens it full size, or the file's icon, with its name and size beside.
 *
 * @param file the file as the message named it
 * @returns the tile
 */
function SentTile({ file }: { file: SentAttachment }): ReactElement {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const { clickFor, modal } = usePreviewModal();
  const drawable = file.src !== undefined && !failed;
  let thumb = <FileText size={20} aria-hidden="true" />;
  if (drawable) {
    thumb = (
      <img
        src={file.src}
        alt={file.name}
        className="size-full object-cover"
        onError={() => {
          // A picture already drawn stays drawn, so an open preview never loses the link focus returns to.
          if (!loaded) {
            setFailed(true);
          }
        }}
        onLoad={() => {
          setLoaded(true);
        }}
        // A picture the browser finished before React attached fires no load event to hear.
        ref={(img) => {
          if (img !== null && img.complete && img.naturalWidth > 0) {
            setLoaded(true);
          }
        }}
      />
    );
  }
  const body = (
    <>
      <span className={ATTACHMENT_THUMB}>{thumb}</span>
      <span className="grid min-w-0 text-left">
        <span className="truncate" title={file.name}>
          {file.name}
        </span>
        <span className="text-[0.7rem]">{file.size}</span>
      </span>
    </>
  );
  // `data-sent-file` keeps a click on any tile, a picture that failed to draw included, off the bubble's said-at line.
  if (!drawable) {
    return (
      <li className={`${ATTACHMENT_TILE} pr-2`} data-sent-file="">
        {body}
      </li>
    );
  }
  // Only once the picture has loaded: before then a click is the link's own new tab.
  let fullSize: Preview | undefined;
  if (loaded) {
    fullSize = { kind: "image", src: file.src, title: file.name };
  }
  return (
    <li className={`${ATTACHMENT_TILE} pr-2`} data-sent-file="">
      <a
        className="flex min-w-0 cursor-zoom-in items-center gap-2 text-inherit no-underline"
        href={file.src}
        onClick={clickFor({ preview: fullSize })}
        rel="noreferrer"
        target="_blank"
        title={`open ${file.name} full size`}
      >
        {body}
      </a>
      {modal}
    </li>
  );
}
