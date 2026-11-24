/*
 * The pure fixtures the as-me draft register's test files share: the payload a parked row carries, the row builder
 * that digests it the way a park binds it, the golden pre-media row and two stored attachments. No disk, no clock.
 */
import { type ParkedSlackDraft, parkedDraftDigest } from "../../../../../outbound/slack/draftRegister.js";
import type { SlackDripMessagePayload } from "../../../../../outbound/slack/types.js";

/** The one-block rich payload every default row carries. */
export const PAYLOAD: SlackDripMessagePayload = {
  blocks: [{ elements: [], type: "rich_text" }],
  form: "rich",
  text: "a draft",
  unfurl_links: true,
  unfurl_media: true,
};

/**
 * One held top-level row in the launch channel, with each field `over` names replaced and its digest minted from
 * the result, exactly as a park binds it.
 *
 * @param over the fields this case changes from the default row
 * @returns the parked row, digested
 */
export function draft({ over = {} }: { over?: Partial<ParkedSlackDraft> } = {}): ParkedSlackDraft {
  const base = {
    advisory: [],
    authorId: "U0SYNADAOWN",
    channel: "C0ISO",
    channelName: "iso-27001",
    form: '{"kind":"one-card","lines":[]}',
    id: "sd-11111111",
    mentions: [{ key: "@ada-example", kind: "person" as const, target: "U1" }],
    payload: PAYLOAD,
    shape: "top-level" as const,
    tsIso: "2026-09-23T00:00:00.000Z",
    why: "the entry-group question for the launch channel",
    ...over,
  };
  return { ...base, digest: parkedDraftDigest({ draft: base }) };
}

/**
 * A held row's content in the shape `slopweaver slack draft show <id> --json` prints it — synthetic Slack ids, a
 * rich-text body of several sections and a link — and its digest under the hashing that holds for a draft with no
 * media. Every approval already given names a digest like this one, so adding a field to the hashed object must
 * leave it byte-for-byte unchanged.
 */
export const GOLDEN_CONTENT = {
  authorId: "U0SYN000001",
  channel: "C0SYN000002",
  mentions: [],
  payload: {
    blocks: [
      {
        elements: [
          {
            elements: [
              {
                text: "hey, been looking at ways to check a change does what it says, without reading every line of it",
                type: "text",
              },
              { text: "\n\n", type: "text" },
            ],
            type: "rich_text_section",
          },
          {
            elements: [
              {
                text: "one thing that helps is two screen recordings side by side: the same steps on the old build and the new one",
                type: "text",
              },
              { text: "\n\n", type: "text" },
            ],
            type: "rich_text_section",
          },
          {
            elements: [
              {
                text: "it's close to an end-to-end test, but sometimes a recording is just the quickest way to show a journey through the app",
                type: "text",
              },
              { text: "\n\n", type: "text" },
            ],
            type: "rich_text_section",
          },
          {
            elements: [
              { text: "the recorder is ", type: "text" },
              {
                text: "record one journey against two builds as one side-by-side video #16400",
                type: "link",
                url: "https://github.com/acme/acme-admin/pull/16400",
              },
              { text: ", with an example video up top. keen to hear what you think", type: "text" },
            ],
            type: "rich_text_section",
          },
        ],
        type: "rich_text",
      },
    ],
    form: "rich",
    text: "hey, been looking at ways to check a change does what it says, without reading every line of it\n\none thing that helps is two screen recordings side by side: the same steps on the old build and the new one\n\nit's close to an end-to-end test, but sometimes a recording is just the quickest way to show a journey through the app\n\nthe recorder is <https://github.com/acme/acme-admin/pull/16400|record one journey against two builds as one side-by-side video #16400>, with an example video up top. keen to hear what you think",
    unfurl_links: true,
    unfurl_media: true,
  },
} satisfies Parameters<typeof parkedDraftDigest>[0]["draft"];
// The digest of GOLDEN_CONTENT above; a change to the content re-pins it, a change to the digest function never does.
export const GOLDEN_DIGEST = "3ff5f92d441b9936de651a7dc5caddef";

/** One stored attachment's row entry. */
export const VIDEO = { bytes: 2747, name: "walkthrough.mp4", sha256: "a".repeat(64) };
export const STILL = { bytes: 12, name: "still.png", sha256: "b".repeat(64) };
