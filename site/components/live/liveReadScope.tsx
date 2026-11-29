"use client";

/*
 * Whose read a live read is: the routed page's, or the shell's around it. The shell mounts one boundary around its
 * `<main>` (`../console/Shell.tsx`), and every `useLive` rendered under it reads as the page's, so a page's own first
 * readings go ahead of the shell's badges in the slot queue (`../../lib/liveSlots.ts`) without the page saying so.
 * A page has nothing to declare, so none can be left at the back of the queue; the measurement that made this a
 * boundary rather than a flag is in `../../lib/liveSlots.ts`.
 */

import { createContext, type ReactElement, type ReactNode, useContext } from "react";

import { type LiveReadScope } from "../../lib/liveSlots";

/** The shell's scope everywhere outside the routed page: the sidebar, its badges, the voice and the build line. */
const LiveReadScopeContext = createContext<LiveReadScope>("shell");

/**
 * Mark everything under it as the routed page's own content, whose live reads go ahead of the shell's.
 *
 * @param children the routed page
 * @returns the boundary
 */
export function PageLiveReads({ children }: { children: ReactNode }): ReactElement {
  return <LiveReadScopeContext.Provider value="page">{children}</LiveReadScopeContext.Provider>;
}

/**
 * Whose content the calling component is.
 *
 * @returns `page` under the routed page's boundary, else `shell`
 */
export function useLiveReadScope(): LiveReadScope {
  return useContext(LiveReadScopeContext);
}
