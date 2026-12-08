/**
 * Unit: which Outlook folders a pass reads, and where each one's round starts. Drafts, Outbox, Junk Email and
 * Deleted Items are left out WITH every folder under them; a folder with no stored link, or any folder under an
 * explicit window, is read whole from an initial round.
 */
import { describe, expect, it } from "vitest";

import { err, ok, unwrap, unwrapErr } from "#lib/result.js";
import { deltaStartFor, discoverOutlookMailFolders, outlookMailReadCap } from "../../../../corpus/outlook/fetch.js";
import type { OutlookApi } from "../../../../live/outlook/apiCore.js";
import { OutlookErrors } from "../../../../live/outlook/errors.js";
import { fakeMailbox, fakeOutlookApi, wireFolder } from "../../../fakeOutlookMailbox.js";

const ANCHOR = {
  deltaLink: "https://graph.microsoft.com/v1.0/fake-delta/folder-inbox",
  recordedAtIso: "2026-10-02T00:00:00.000Z",
  version: 1,
} as const;

/** A mailbox with Deleted Items holding a user-made subfolder, and that subfolder a child of its own. */
function mailboxWithDeletedTree(): ReturnType<typeof fakeMailbox> {
  const mailbox = fakeMailbox();
  mailbox.folders.push(
    wireFolder({ id: "folder-deleted", over: { childFolderCount: 1, displayName: "Deleted Items" } }),
    wireFolder({
      id: "folder-old",
      over: { childFolderCount: 1, displayName: "Old", parentFolderId: "folder-deleted" },
    }),
    wireFolder({ id: "folder-older", over: { displayName: "Older", parentFolderId: "folder-old" } }),
  );
  mailbox.wellKnown["deleteditems"] = "folder-deleted";
  return mailbox;
}

describe("outlookMailReadCap", () => {
  it("takes the tighter of the two caps, and none when neither was given", () => {
    expect(outlookMailReadCap({ fetchCap: 5, sample: 3 })).toEqual({ maxMessages: 3 });
    expect(outlookMailReadCap({ fetchCap: 2, sample: undefined })).toEqual({ maxMessages: 2 });
    expect(outlookMailReadCap({ fetchCap: undefined, sample: undefined })).toBeUndefined();
  });
});

describe("discoverOutlookMailFolders", () => {
  it("reads every visible folder bar an excluded tree, and notes a well-known folder the mailbox lacks", async () => {
    const discovered = unwrap(
      await discoverOutlookMailFolders({ api: fakeOutlookApi({ mailbox: mailboxWithDeletedTree() }) }),
    );
    expect(discovered.folders.map((read) => read.id)).toEqual(["folder-inbox", "folder-archive"]);
    expect(discovered.excluded).toBe(3);
    expect(discovered.truncated).toBe(false);
    expect(discovered.notes).toEqual([
      "this mailbox has no drafts folder, so there is nothing of it to leave out",
      "this mailbox has no outbox folder, so there is nothing of it to leave out",
      "this mailbox has no junkemail folder, so there is nothing of it to leave out",
    ]);
  });

  it("fails rather than reading on when an exclusion cannot be resolved for any reason but absence", async () => {
    const api: OutlookApi = {
      ...fakeOutlookApi({ mailbox: fakeMailbox() }),
      getFolder: async () => err(OutlookErrors.apiFailed({ message: "429 throttled" })),
    };
    expect(unwrapErr(await discoverOutlookMailFolders({ api })).message).toContain("429 throttled");
  });
});

/**
 * An Outlook seam whose folder listing answers from an explicit table, parent id to children (`root` for the
 * top), so a child listing can disagree with the `parentFolderId` each child carries — the shape Graph is free
 * to answer and the fake mailbox, which lists by that field, cannot express. Deleted Items resolves to
 * `folder-deleted`; the other three excluded roots are absent.
 */
function listedApi({ listings }: { listings: Record<string, ReturnType<typeof wireFolder>[]> }): OutlookApi {
  const mailbox = fakeMailbox();
  mailbox.folders.push(wireFolder({ id: "folder-deleted", over: { displayName: "Deleted Items" } }));
  mailbox.wellKnown["deleteditems"] = "folder-deleted";
  return {
    ...fakeOutlookApi({ mailbox }),
    listFolders: async (start) => {
      let parent = "root";
      if ("first" in start && start.first.parentId !== undefined) {
        parent = start.first.parentId;
      }
      const items = Object.hasOwn(listings, parent) ? listings[parent]! : [];
      return ok({ items, nextLink: undefined });
    },
  };
}

/** The top level every escape below shares: Inbox, and Deleted Items with one child listed under it. */
const TOP = [
  wireFolder({ id: "folder-inbox", over: { displayName: "Inbox" } }),
  wireFolder({ id: "folder-deleted", over: { childFolderCount: 1, displayName: "Deleted Items" } }),
];

// Escape 2 (a folder moved under Deleted Items after the walk) is the residue `fetch.ts`'s header states, not a
// walk property, so it has no case here.
describe("discoverOutlookMailFolders — the review escapes, each a folder listed under Deleted Items", () => {
  it("escape 1: leaves out a folder the walk lists at the top AND under Deleted Items", async () => {
    const moved = wireFolder({ id: "folder-moved", over: { displayName: "Moved" } });
    const api = listedApi({
      listings: { "folder-deleted": [{ ...moved, parentFolderId: "folder-deleted" }], root: [...TOP, moved] },
    });
    const discovered = unwrap(await discoverOutlookMailFolders({ api }));
    expect(discovered.folders.map((read) => read.id)).toEqual(["folder-inbox"]);
    expect(discovered.excluded).toBe(2);
  });

  it("escape 3: leaves out a child of Deleted Items whose answer omits its parent", async () => {
    const kid = wireFolder({ id: "folder-kid", over: { displayName: "Kid", parentFolderId: undefined } });
    const discovered = unwrap(
      await discoverOutlookMailFolders({ api: listedApi({ listings: { "folder-deleted": [kid], root: TOP } }) }),
    );
    expect(discovered.folders.map((read) => read.id)).toEqual(["folder-inbox"]);
    expect(discovered.excluded).toBe(2);
  });

  it("escape 4: leaves out a child of Deleted Items whose answer names a different parent", async () => {
    const kid = wireFolder({ id: "folder-kid", over: { displayName: "Kid", parentFolderId: "msgfolderroot" } });
    const discovered = unwrap(
      await discoverOutlookMailFolders({ api: listedApi({ listings: { "folder-deleted": [kid], root: TOP } }) }),
    );
    expect(discovered.folders.map((read) => read.id)).toEqual(["folder-inbox"]);
    expect(discovered.excluded).toBe(2);
  });

  it("leaves out an excluded root wherever the walk lists it, with everything listed under it", async () => {
    const inbox = wireFolder({ id: "folder-inbox", over: { childFolderCount: 1, displayName: "Inbox" } });
    const deletedUnderInbox = wireFolder({
      id: "folder-deleted",
      over: { childFolderCount: 1, displayName: "Deleted Items", parentFolderId: "folder-inbox" },
    });
    const kid = wireFolder({ id: "folder-kid", over: { displayName: "Kid", parentFolderId: "folder-inbox" } });
    const api = listedApi({
      listings: { "folder-deleted": [kid], "folder-inbox": [deletedUnderInbox], root: [inbox] },
    });
    const discovered = unwrap(await discoverOutlookMailFolders({ api }));
    expect(discovered.folders.map((read) => read.id)).toEqual(["folder-inbox"]);
    expect(discovered.excluded).toBe(2);
  });

  it("reads a folder listed twice outside every excluded tree once, so its round is never doubled", async () => {
    const inbox = wireFolder({ id: "folder-inbox", over: { childFolderCount: 1, displayName: "Inbox" } });
    const twice = wireFolder({ id: "folder-twice", over: { displayName: "Twice" } });
    const api = listedApi({ listings: { "folder-inbox": [twice], root: [inbox, twice] } });
    const discovered = unwrap(await discoverOutlookMailFolders({ api }));
    expect(discovered.folders.map((read) => read.id)).toEqual(["folder-inbox", "folder-twice"]);
    expect(discovered.excluded).toBe(0);
  });
});

describe("deltaStartFor", () => {
  it("reads a folder with no stored link from an initial round", () => {
    expect(deltaStartFor({ anchors: {}, cursorOverridden: false, folderId: "folder-inbox" })).toStrictEqual({
      first: { folderId: "folder-inbox" },
    });
  });

  it("resumes a folder from its stored link", () => {
    expect(
      deltaStartFor({ anchors: { "folder-inbox": ANCHOR }, cursorOverridden: false, folderId: "folder-inbox" }),
    ).toStrictEqual({ link: ANCHOR.deltaLink });
  });

  it("reads a folder whole under an explicit window, whatever link it holds", () => {
    expect(
      deltaStartFor({ anchors: { "folder-inbox": ANCHOR }, cursorOverridden: true, folderId: "folder-inbox" }),
    ).toStrictEqual({ first: { folderId: "folder-inbox" } });
  });
});
