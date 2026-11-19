/**
 * Serving a picture the owner attached in the Messenger back to their sent bubble: only a store id and one name
 * segment spell a file, nothing outside the store is read, and only a picture is answered. Round-trips a throwaway
 * home laid out the way `src/talk/attachmentStore.ts` keeps one.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { consoleHomePaths } from "../../lib/consoleHome";
import { serveTalkAttachment, stillTheNamedFile, talkAttachmentPath } from "../../lib/talkAttachmentServe";

/** A PNG's signature and a few bytes past it — enough to be typed, not decoded. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
/** A GIF's signature: a picture the draft-media route serves and the attachment store never keeps. */
const GIF = Uint8Array.from(Buffer.from("GIF89a\u0000\u0001"));

const ID = "8c12669e-017a-444b-8602-775f5fd20b4b";
const NAME = `Screenshot 2026-11-19 at 10.52.03${String.fromCodePoint(0x202f)}pm.png`;

let home: string;
let store: string;

/** Keep bytes the way the store does: `<store>/<id>/<name>`. */
function keep({ id = ID, name = NAME, bytes }: { id?: string; name?: string; bytes: Uint8Array }): void {
  mkdirSync(join(store, id), { recursive: true });
  writeFileSync(join(store, id, name), bytes);
}

/** The route's answer for one id and name, `at` naming the store's own file unless a case says otherwise. */
function serve({
  id = ID,
  name = NAME,
  at,
}: { id?: string; name?: string; at?: string | null } = {}): Promise<Response> {
  let named: string | null = join(store, id, name);
  if (at !== undefined) {
    named = at;
  }
  return serveTalkAttachment({ at: named, home, id, name, store });
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "talk-attach-"));
  store = consoleHomePaths({ home }).talkAttachments;
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

describe("serveTalkAttachment", () => {
  it("answers a kept picture's exact bytes, typed by them, never cached, sniffing off", async () => {
    keep({ bytes: PNG });
    const response = await serve();
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
  });

  it("refuses a kept text file and a picture type the store never keeps", async () => {
    keep({ bytes: Uint8Array.from(Buffer.from("# notes\n")), name: "notes.md" });
    keep({ bytes: GIF, name: "anim.gif" });
    const statuses = [(await serve({ name: "notes.md" })).status, (await serve({ name: "anim.gif" })).status];
    expect(statuses).toEqual([404, 404]);
  });

  it("refuses a missing file, an empty one and a directory where the file should be", async () => {
    keep({ bytes: new Uint8Array(0), name: "empty.png" });
    mkdirSync(join(store, ID, "dir.png"));
    const statuses = [
      (await serve({ name: "absent.png" })).status,
      (await serve({ name: "empty.png" })).status,
      (await serve({ name: "dir.png" })).status,
    ];
    expect(statuses).toEqual([404, 404, 404]);
  });

  it("refuses a file reached through a linked store directory, or linked itself", async () => {
    const outside = mkdtempSync(join(tmpdir(), "talk-attach-outside-"));
    writeFileSync(join(outside, NAME), PNG);
    mkdirSync(store, { recursive: true });
    symlinkSync(outside, join(store, ID));
    const otherId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    mkdirSync(join(store, otherId));
    symlinkSync(join(outside, NAME), join(store, otherId, NAME));
    const statuses = [(await serve()).status, (await serve({ id: otherId })).status];
    rmSync(outside, { force: true, recursive: true });
    expect(statuses).toEqual([404, 404]);
  });

  it("refuses a linked talk directory between the home and the store", async () => {
    const outside = mkdtempSync(join(tmpdir(), "talk-attach-outside-"));
    mkdirSync(join(outside, "attachments", ID), { recursive: true });
    writeFileSync(join(outside, "attachments", ID, NAME), PNG);
    symlinkSync(outside, join(home, "talk"));
    const status = (await serve()).status;
    rmSync(outside, { force: true, recursive: true });
    expect(status).toBe(404);
  });

  it("answers only when the line's own path is this very file, however that path is spelled", async () => {
    keep({ bytes: PNG });
    const linkedHome = `${home}-link`;
    symlinkSync(home, linkedHome);
    const status = (await serve({ at: join(linkedHome, "talk", "attachments", ID, NAME) })).status;
    rmSync(linkedHome, { force: true });
    expect(status).toBe(200);
  });

  it("refuses a line naming another home's file that shares the store suffix, or naming no path at all", async () => {
    keep({ bytes: PNG });
    const other = mkdtempSync(join(tmpdir(), "talk-attach-other-"));
    const otherFile = join(other, "talk", "attachments", ID, NAME);
    mkdirSync(join(other, "talk", "attachments", ID), { recursive: true });
    writeFileSync(otherFile, Uint8Array.from([...PNG, 0x02]));
    const statuses = [
      (await serve({ at: otherFile })).status,
      (await serve({ at: join(tmpdir(), "absent-home", "talk", "attachments", ID, NAME) })).status,
      (await serve({ at: null })).status,
      (await serve({ at: `talk/attachments/${ID}/${NAME}` })).status,
    ];
    rmSync(other, { force: true, recursive: true });
    expect(statuses).toEqual([404, 404, 404, 404]);
  });
});

describe("stillTheNamedFile", () => {
  /** What the post-open check answers for the file the route's own path opens now. */
  async function judged(): Promise<boolean> {
    const path = join(store, ID, NAME);
    const handle = await open(path, "r");
    try {
      return await stillTheNamedFile({ at: path, home, opened: await handle.stat(), path, store });
    } finally {
      await handle.close();
    }
  }

  it("accepts the kept file the route opened", async () => {
    keep({ bytes: PNG });
    expect(await judged()).toBe(true);
  });

  it("refuses a file opened after the store was swapped for a link, though the store's real path moved with it", async () => {
    const outside = mkdtempSync(join(tmpdir(), "talk-attach-outside-"));
    mkdirSync(join(outside, ID));
    writeFileSync(join(outside, ID, NAME), PNG);
    mkdirSync(join(home, "talk"));
    symlinkSync(outside, store);
    const verdict = await judged();
    rmSync(outside, { force: true, recursive: true });
    expect(verdict).toBe(false);
  });
});

describe("talkAttachmentPath", () => {
  it("joins only a lowercase v4 id and one plain name segment under the store", () => {
    expect(talkAttachmentPath({ id: ID, name: NAME, store: "/s" })).toBe(`/s/${ID}/${NAME}`);
    const refused = [
      { id: "../etc", name: NAME },
      { id: ID.toUpperCase(), name: NAME },
      { id: "8c12669e-017a-144b-8602-775f5fd20b4b", name: NAME },
      { id: ID, name: "../passwd" },
      { id: ID, name: "a/b.png" },
      { id: ID, name: "a\\b.png" },
      { id: ID, name: ".." },
      { id: ID, name: "" },
      { id: ID, name: "a\u0000.png" },
      { id: ID, name: `${"x".repeat(241)}.png` },
    ].map(({ id, name }) => talkAttachmentPath({ id, name, store: "/s" }));
    expect(refused).toEqual(Array.from({ length: 10 }, () => undefined));
  });
});
