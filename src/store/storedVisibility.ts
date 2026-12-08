/**
 * The read scope a content row is written with, decided at the write itself.
 *
 * `projectRecord` already reads `visibilityForRecord`, so a projected record arrives private when its source or
 * kind has no public lane. This is the second, independent half: `writeBatch` applies it to every row it inserts,
 * so a projected record built anywhere else cannot reach the bot's read role public either. The leak then needs
 * the write boundary to fail as well as the projector, the same two-failure shape `../corpus/visibility.ts` gives
 * the corpus.
 */
import { isAlwaysPrivateKind, isAlwaysPrivateSource } from "../corpus/visibility.js";

import type { ProjectedContent } from "./project.js";

/**
 * The read scope a content row is written and classified with: private for an always-private source or kind,
 * whatever the row carries, else the row's own.
 *
 * @param source the row's origin system
 * @param kind the row's unit type
 * @param visibility the read scope the row carries
 * @returns `"private"` for an always-private source or kind, else `visibility` unchanged
 */
export function storedVisibility({
  source,
  kind,
  visibility,
}: {
  source: ProjectedContent["source"];
  kind: ProjectedContent["kind"];
  visibility: ProjectedContent["visibility"];
}): ProjectedContent["visibility"] {
  const alwaysPrivate = isAlwaysPrivateSource({ source }) || isAlwaysPrivateKind({ kind });
  return alwaysPrivate ? "private" : visibility;
}
