/*
 * A sent message read back for its bubble: the run of attachment lines `messengerMessageOf` appended is split off its
 * end and drawn as tiles, and anything that is not exactly that shape stays the owner's words. Round-tripped through
 * the producer itself, so a change to the line that this reader no longer matches fails here.
 */
import { describe, expect, it } from "vitest";

import {
  type MessengerAttachReceipt,
  messengerAttachmentLine,
  messengerMessageOf,
} from "../../lib/messengerAttachment";
import { sentMessageOf } from "../../lib/sentMessengerAttachment";

const ID = "8c12669e-017a-444b-8602-775f5fd20b4b";
const ROOT = "/Users/acme/.slopweaver/talk/attachments";
/** A macOS screenshot name: spaces, and a narrow no-break space before "pm". */
const SCREENSHOT = `Screenshot 2026-11-19 at 10.52.03${String.fromCodePoint(0x202f)}pm.png`;

const picture: MessengerAttachReceipt = {
  bytes: 473_088,
  kind: "picture",
  name: SCREENSHOT,
  path: `${ROOT}/${ID}/${SCREENSHOT}`,
};
const notes: MessengerAttachReceipt = {
  bytes: 900,
  kind: "text",
  name: "notes.md",
  path: `${ROOT}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/notes.md`,
};

/** The message exactly as the composer sends it. */
function sent({ draft, receipts }: { draft: string; receipts: readonly MessengerAttachReceipt[] }): string {
  const message = messengerMessageOf({ draft, receipts });
  expect(message.kind).toBe("ok");
  return (message as { kind: "ok"; text: string }).text;
}

describe("sentMessageOf", () => {
  it("splits the typed words from every file the message carried, in order, a picture given its route", () => {
    const text = sent({ draft: "this toast looks broken\nsee the shot", receipts: [picture, notes] });
    expect(sentMessageOf({ text })).toEqual({
      attachments: [
        {
          kind: "picture",
          name: SCREENSHOT,
          size: "462 KB",
          src: `/api/talk/attachment/${ID}/Screenshot%202026-11-19%20at%2010.52.03%E2%80%AFpm.png?at=${encodeURIComponent(picture.path)}`,
        },
        { kind: "text", name: "notes.md", size: "900 B" },
      ],
      words: "this toast looks broken\nsee the shot",
    });
  });

  it("reads a message of files alone as no words", () => {
    expect(sentMessageOf({ text: sent({ draft: "  ", receipts: [notes] }) })).toEqual({
      attachments: [{ kind: "text", name: "notes.md", size: "900 B" }],
      words: "",
    });
  });

  it("keeps a trailing line break the owner typed", () => {
    expect(sentMessageOf({ text: sent({ draft: "two lines\n", receipts: [notes] }) }).words).toBe("two lines\n");
  });

  it("reads a quote in a name back exactly", () => {
    const name = 'a "b" c.txt';
    const odd: MessengerAttachReceipt = { ...notes, name, path: `${ROOT}/${ID}/${name}` };
    expect(sentMessageOf({ text: sent({ draft: "", receipts: [odd] }) }).attachments).toEqual([
      { kind: "text", name, size: "900 B" },
    ]);
  });

  it("keeps a line whose name or path is a JSON spelling the producer never writes as words", () => {
    const path = `${ROOT}/${ID}/a.txt`;
    const texts = [
      `[Attached: "\\u0061.txt", a text file of 1 B, saved at ${JSON.stringify(path)}. Read it with file_read.]`,
      `[Attached: "a.txt", a text file of 1 B, saved at ${JSON.stringify(path).replace("a.txt", "\\u0061.txt")}. Read it with file_read.]`,
    ];
    expect(texts.map((text) => sentMessageOf({ text }))).toEqual(
      texts.map((text) => ({ attachments: [], words: text })),
    );
    const canonical = `[Attached: "a.txt", a text file of 1 B, saved at ${JSON.stringify(path)}. Read it with file_read.]`;
    expect(sentMessageOf({ text: canonical }).attachments).toEqual([{ kind: "text", name: "a.txt", size: "1 B" }]);
  });

  it("keeps a producer-shaped line the owner typed naming a path outside the store as words", () => {
    const text = '[Attached: "notes.md", a text file of 900 B, saved at "/tmp/notes.md". Read it with file_read.]';
    expect(sent({ draft: text, receipts: [] })).toBe(text);
    expect(sentMessageOf({ text })).toEqual({ attachments: [], words: text });
  });

  it("leaves a message with no attachment line as words, whole", () => {
    expect(sentMessageOf({ text: "just words\n\nmore" })).toEqual({ attachments: [], words: "just words\n\nmore" });
  });

  it("keeps a look-alike line in the middle as words", () => {
    const line = messengerAttachmentLine({ receipt: notes });
    const text = `before\n${line}\nafter`;
    expect(sentMessageOf({ text })).toEqual({ attachments: [], words: text });
  });

  it("takes no line when the producer's blank line is missing before the run", () => {
    const text = `words\n${messengerAttachmentLine({ receipt: notes })}`;
    expect(sentMessageOf({ text })).toEqual({ attachments: [], words: text });
  });

  it("stops at a malformed final line, so the lines before it stay words too", () => {
    const text = `${sent({ draft: "hi", receipts: [notes] })}\n[Attached: "x", a picture of 1 KB, saved at "/y". Read it.]`;
    expect(sentMessageOf({ text })).toEqual({ attachments: [], words: text });
  });

  it("keeps a line whose size the producer could never write as words", () => {
    const sizes = ["1..2 B", "01 B", "1.25 KB", "9 KB", "1.5 B", "12 TB"];
    const texts = sizes.map(
      (size) => `hello\n\n[Attached: "x", a text file of ${size}, saved at "${ROOT}/${ID}/x". Read it with file_read.]`,
    );
    expect(texts.map((text) => sentMessageOf({ text }).words)).toEqual(texts);
  });

  it("reads every size the producer writes", () => {
    const sizes = [0, 1023, 1024, 10_240, 1_048_064, 5 * 1024 ** 3].map((bytes) =>
      sentMessageOf({ text: sent({ draft: "", receipts: [{ ...notes, bytes }] }) }).attachments.map(
        (file) => file.size,
      ),
    );
    expect(sizes).toEqual([["0 B"], ["1023 B"], ["1.0 KB"], ["10 KB"], ["1024 KB"], ["5.0 GB"]]);
  });

  it("keeps a line as words unless its path is the store's own shape ending in its name", () => {
    const shapes = [
      `${ROOT}/${ID}/other.png`,
      `${ROOT}/${ID}/nested/${SCREENSHOT}`,
      `${ROOT}/not-a-uuid/${SCREENSHOT}`,
      `${ROOT}/8C12669E-017A-444B-8602-775F5FD20B4B/${SCREENSHOT}`,
      `/Users/acme/.slopweaver/talk/attachments-old/${ID}/${SCREENSHOT}`,
    ];
    const texts = shapes.map((path) => sent({ draft: "hi", receipts: [{ ...picture, path }] }));
    expect(texts.map((text) => sentMessageOf({ text }))).toEqual(
      texts.map((text) => ({ attachments: [], words: text })),
    );
  });

  it("gives a text file no route even under the store", () => {
    const text = sent({ draft: "", receipts: [{ ...notes, path: `${ROOT}/${ID}/notes.md` }] });
    expect(sentMessageOf({ text }).attachments[0].src).toBeUndefined();
  });
});
