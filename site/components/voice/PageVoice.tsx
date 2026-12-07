"use client";

import type { ReactElement } from "react";

import { publishedPageReference } from "../../lib/publishedPageVoice";
import { usePageReading, usePageTitle } from "./voiceContext";

/**
 * Names the page to the console voice. Rendered by `PageHead`, so every console page is named with no line
 * of its own, and `PageHead` itself stays a component the server can render. The viewer also passes the slug of a
 * published page it shows, so `read_page` reads that page's words rather than answering that it registers none
 * (`../../lib/publishedPageVoice.ts`), and the card it was opened from, so the owner's words over a card's briefing are
 * said over that card (`../../lib/inAppView.ts` `viewedFromOpen`).
 *
 * @param title the page's own title
 * @param publishedPageSlug the store page the viewer shows, absent on every other page
 * @param open the raw key of the card the viewer was opened from, absent on every other page
 * @returns nothing visible
 */
export function PageVoice({
  title,
  publishedPageSlug,
  open,
}: {
  title: string;
  publishedPageSlug?: string | undefined;
  open?: string | undefined;
}): ReactElement | null {
  usePageTitle({ title });
  if (publishedPageSlug === undefined && open === undefined) {
    return null;
  }
  return <ViewerPageReading open={open} slug={publishedPageSlug} />;
}

/**
 * Registers the viewer's reading: the card it was opened from, and a published page's reference when it shows one —
 * its own component, so the hook is never called conditionally and a page with neither registers no reading at all. A
 * file that is not a published page registers its card with no words, which crosses to the voice's window as no
 * reading, as before (`../../lib/desktopPageReading.ts` `pageReadingForShell`).
 *
 * @param open the raw key of the card the viewer was opened from
 * @param slug the store page the viewer shows
 * @returns nothing visible
 */
function ViewerPageReading({ open, slug }: { open: string | undefined; slug: string | undefined }): null {
  usePageReading({ open, shows: slug === undefined ? undefined : publishedPageReference({ slug }) });
  return null;
}
