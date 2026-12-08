/**
 * The Outlook mailbox's folders: the visible hierarchy, and turning what the owner typed — a well-known name,
 * a display name, or an id — into exactly one folder.
 *
 * Display names are values, not identifiers: two folders may share one at different depths, so a name that
 * matches more than one folder is refused naming each id, never resolved to the first. A well-known name
 * (`inbox`, `archive`, …) is asked of Graph directly, because Graph resolves it and the display name a user
 * sees for the same folder is localised.
 */
import { unsetFieldAsNull } from "#lib/absent.js";
import { err, ok, type Result } from "#lib/result.js";
import type { OutlookApi, PageStart } from "./apiCore.js";
import { type OutlookError, OutlookErrors } from "./errors.js";
import type { GraphMailFolder } from "./graphWire.js";

/** One folder as the verbs print it. */
export interface OutlookFolder {
  readonly id: string;
  readonly displayName: string;
  readonly parentFolderId: string | null;
  /** The display names from the top of the hierarchy down to this folder, for a reader telling twins apart. */
  readonly path: readonly string[];
  readonly totalItemCount: number;
  readonly unreadItemCount: number;
  readonly childFolderCount: number;
}

/** The hierarchy, and whether the walk stopped before reaching all of it. */
export interface FolderWalk {
  readonly folders: readonly OutlookFolder[];
  /** True when {@link MAX_FOLDER_PAGES} was reached; the listing is then a prefix, and says so. */
  readonly truncated: boolean;
}

/** The well-known folder names Graph resolves itself — Microsoft's documented `wellKnownFolderName` set for mail. */
const WELL_KNOWN = new Set([
  "archive",
  "clutter",
  "conflicts",
  "conversationhistory",
  "deleteditems",
  "drafts",
  "inbox",
  "junkemail",
  "localfailures",
  "msgfolderroot",
  "outbox",
  "recoverableitemsdeletions",
  "scheduled",
  "searchfolders",
  "sentitems",
  "serverfailures",
  "syncissues",
]);

/** How many folder pages one walk reads before it stops and reports itself truncated. */
const MAX_FOLDER_PAGES = 50;

/**
 * Whether a reference is a well-known folder name Graph resolves itself.
 *
 * @param reference what the owner typed
 * @returns true for `inbox`, `Archive`, `sentitems` and the rest of Microsoft's set, case-insensitively
 */
export function isWellKnownFolder({ reference }: { reference: string }): boolean {
  return WELL_KNOWN.has(reference.toLowerCase());
}

/**
 * One wire folder as the verbs print it, refusing an answer missing a field the `$select` asked for.
 *
 * A child level's listing already names its parent, so a folder whose wire answer omits `parentFolderId` takes the
 * folder it was listed under, keeping the hierarchy as the walk observed it. A non-null wire value is kept as Graph
 * sent it, conflicting or not; nothing decides mail exclusion from this field ({@link walkFoldersWithExclusions}).
 *
 * @param path the display names above this folder
 * @param listedUnder the id of the folder whose children this listing was, or undefined at the top level
 * @returns the folder, or the missing field
 */
export function toOutlookFolder({
  folder,
  path,
  listedUnder,
}: {
  folder: GraphMailFolder;
  path: readonly string[];
  listedUnder: string | undefined;
}): Result<OutlookFolder, OutlookError> {
  const operation = "outlook.folders.list";
  const { displayName, totalItemCount, unreadItemCount, childFolderCount } = folder;
  if (displayName == null) {
    return err(OutlookErrors.responseFieldMissing({ field: "displayName", operation }));
  }
  if (totalItemCount === undefined || unreadItemCount === undefined || childFolderCount === undefined) {
    return err(OutlookErrors.responseFieldMissing({ field: "item counts", operation }));
  }
  let parentFolderId = unsetFieldAsNull({ key: "parentFolderId", record: folder });
  if (parentFolderId === null && listedUnder !== undefined) {
    parentFolderId = listedUnder;
  }
  return ok({
    childFolderCount,
    displayName,
    id: folder.id,
    parentFolderId,
    path: [...path, displayName],
    totalItemCount,
    unreadItemCount,
  });
}

/**
 * Walk the visible folder hierarchy breadth-first, every page of every level, up to {@link MAX_FOLDER_PAGES}.
 * Hidden folders are left out, as Outlook leaves them out.
 *
 * @param api the Outlook seam
 * @returns every visible folder with its path, or the first failure
 */
export async function walkFolders({ api }: { api: OutlookApi }): Promise<Result<FolderWalk, OutlookError>> {
  const walked = await walkListings({ api, excludedRootIds: new Set() });
  if (walked.isErr()) {
    return err(walked.error);
  }
  return ok({ folders: walked.value.listings.map((listing) => listing.folder), truncated: walked.value.truncated });
}

/** One placement of a folder in a walk, and whether the walk reached it through an excluded folder. */
export interface OutlookFolderListing {
  readonly folder: OutlookFolder;
  /** True when this listing IS an excluded root, or was listed (at any depth) under one. */
  readonly excluded: boolean;
}

/** Every listing one walk saw, a folder possibly more than once, and whether the walk stopped early. */
export interface FolderListingWalk {
  readonly listings: readonly OutlookFolderListing[];
  /** True when {@link MAX_FOLDER_PAGES} was reached; the listings are then a prefix. */
  readonly truncated: boolean;
}

/**
 * The same walk as {@link walkFolders}, each listing marked by HOW THE WALK REACHED IT: a listing whose id is one of
 * `excludedRootIds`, and every listing found through an excluded folder's child listing, is excluded. The mark is
 * inherited down the queue and never read from `parentFolderId`, so no wire value, present, missing or conflicting,
 * can put a listing back. The walk still descends into excluded trees, so their members are seen and counted.
 *
 * @param api the Outlook seam
 * @param excludedRootIds the ids of the folders whose whole trees are excluded
 * @returns every visible listing with its mark, or the first failure
 */
export async function walkFoldersWithExclusions({
  api,
  excludedRootIds,
}: {
  api: OutlookApi;
  excludedRootIds: ReadonlySet<string>;
}): Promise<Result<FolderListingWalk, OutlookError>> {
  return walkListings({ api, excludedRootIds });
}

/** The breadth-first walk both exports share, every page of every level, up to {@link MAX_FOLDER_PAGES}. */
async function walkListings({
  api,
  excludedRootIds,
}: {
  api: OutlookApi;
  excludedRootIds: ReadonlySet<string>;
}): Promise<Result<FolderListingWalk, OutlookError>> {
  const listings: OutlookFolderListing[] = [];
  const queue: FolderLevel[] = [{ excluded: false, parentId: undefined, path: [] }];
  let pages = 0;
  for (let level = queue.shift(); level !== undefined; level = queue.shift()) {
    const walked = await walkLevel({ api, excludedRootIds, level, listings, pagesUsed: pages, queue });
    if (walked.isErr()) {
      return err(walked.error);
    }
    if (walked.value.truncated) {
      return ok({ listings, truncated: true });
    }
    pages = walked.value.pagesUsed;
  }
  return ok({ listings, truncated: false });
}

/**
 * One level of the hierarchy still to read: the parent's id (none for the top), its display-name path, and whether
 * the walk reached that parent through an excluded folder.
 */
interface FolderLevel {
  readonly excluded: boolean;
  readonly parentId: string | undefined;
  readonly path: readonly string[];
}

/**
 * Read every page of one level, appending each visible listing and queueing each folder that has children. Stops at
 * {@link MAX_FOLDER_PAGES} across the whole walk, which `pagesUsed` carries in and out.
 */
async function walkLevel({
  api,
  excludedRootIds,
  level,
  listings,
  pagesUsed,
  queue,
}: {
  api: OutlookApi;
  excludedRootIds: ReadonlySet<string>;
  level: FolderLevel;
  listings: OutlookFolderListing[];
  pagesUsed: number;
  queue: FolderLevel[];
}): Promise<Result<{ pagesUsed: number; truncated: boolean }, OutlookError>> {
  let pages = pagesUsed;
  let start: PageStart<{ parentId: string | undefined }> = { first: { parentId: level.parentId } };
  for (;;) {
    if (pages >= MAX_FOLDER_PAGES) {
      return ok({ pagesUsed: pages, truncated: true });
    }
    pages += 1;
    const page = await api.listFolders(start);
    if (page.isErr()) {
      return err(page.error);
    }
    const accepted = acceptFolderPage({ excludedRootIds, items: page.value.items, level, listings, queue });
    if (accepted.isErr()) {
      return err(accepted.error);
    }
    if (page.value.nextLink === undefined) {
      return ok({ pagesUsed: pages, truncated: false });
    }
    start = { link: page.value.nextLink };
  }
}

/**
 * Append one page's visible listings under `level`, each excluded when its level was or its own id is an excluded
 * root, and queue each folder that has children with that same mark; hidden ones are skipped.
 */
function acceptFolderPage({
  excludedRootIds,
  items,
  level,
  listings,
  queue,
}: {
  excludedRootIds: ReadonlySet<string>;
  items: readonly GraphMailFolder[];
  level: FolderLevel;
  listings: OutlookFolderListing[];
  queue: FolderLevel[];
}): Result<void, OutlookError> {
  for (const wire of items) {
    if (wire.isHidden === true) {
      continue;
    }
    const folder = toOutlookFolder({ folder: wire, listedUnder: level.parentId, path: level.path });
    if (folder.isErr()) {
      return err(folder.error);
    }
    const excluded = level.excluded || excludedRootIds.has(folder.value.id);
    listings.push({ excluded, folder: folder.value });
    if (folder.value.childFolderCount > 0) {
      queue.push({ excluded, parentId: folder.value.id, path: folder.value.path });
    }
  }
  return ok(undefined);
}

/**
 * Pick exactly one folder from a walked hierarchy by id, or by display name case-insensitively.
 *
 * @param folders the walked hierarchy
 * @param reference what the owner typed
 * @returns the one folder, or a refusal naming every candidate
 */
export function pickFolder({
  folders,
  reference,
}: {
  folders: readonly OutlookFolder[];
  reference: string;
}): Result<OutlookFolder, OutlookError> {
  const byId = folders.find((folder) => folder.id === reference);
  if (byId !== undefined) {
    return ok(byId);
  }
  const wanted = reference.toLowerCase();
  const byName = folders.filter((folder) => folder.displayName.toLowerCase() === wanted);
  const [only] = byName;
  if (only !== undefined && byName.length === 1) {
    return ok(only);
  }
  return err(
    OutlookErrors.referenceUnresolved({
      candidates: byName.map((folder) => `${folder.path.join("/")} (${folder.id})`),
      kind: "folder",
      reference,
    }),
  );
}

/**
 * Resolve what the owner typed to something a folder path segment takes: a well-known name as itself (Graph
 * accepts `inbox` wherever it accepts an id), anything else through the walked hierarchy.
 *
 * @param api the Outlook seam
 * @param reference a well-known name, a display name or an id
 * @returns the folder's id or well-known name, or why it did not resolve to exactly one
 */
export async function resolveFolderId({
  api,
  reference,
}: {
  api: OutlookApi;
  reference: string;
}): Promise<Result<string, OutlookError>> {
  if (isWellKnownFolder({ reference })) {
    return ok(reference.toLowerCase());
  }
  const walk = await walkFolders({ api });
  if (walk.isErr()) {
    return err(walk.error);
  }
  return pickFolder({ folders: walk.value.folders, reference }).map((folder) => folder.id);
}
