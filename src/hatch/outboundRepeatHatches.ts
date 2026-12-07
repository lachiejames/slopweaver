/**
 * The escape-hatch rows for an outbound write that REPEATS or carries a dead link — a duplicate send inside
 * the reservation window, the same words twice in one place, a second review-thread reply before anybody
 * answered, and a Datadog console host no site serves.
 *
 * Cut out of `./answerDoorHatches.ts` when every outbound row gained its near-misses and that file passed the
 * 300-code-line cap. Spread directly after it in `./registry.ts`, so the register's order is unchanged.
 */

import type { EscapeHatch } from "./types.js";

/** Every hatch on a repeated outbound write or a dead console link, in register order. */
export const OUTBOUND_REPEAT_HATCHES = [
  {
    caught:
      "the same message content was already sent to this target inside the reservation window, so this is a duplicate send",
    command: "slopweaver slack post",
    exceptions: [
      "the first send failed at the provider and left nothing visible in the channel",
      "the repeat IS the point — a scheduled reminder whose text does not change",
    ],
    id: "slack-duplicate-send",
    key: { kind: "door-token", token: "slack.duplicate-send:v1" },
    lane: "journalled",
    notExceptions: [
      "nobody acknowledged the first copy or it may have been missed, but it is visible at the target, so sending it again is a duplicate",
    ],
    reader: "src/outbound/slack/duplicateGate.ts",
    standing: "ruled",
  },
  // A dead app.-prefixed regional Datadog link is banned from going out on any integration's writes. It guards every
  // provider write transport, not only the answer door — it sits in this file because this is the outbound group.
  {
    caught:
      "the write carries an app.-prefixed regional Datadog console host, which no Datadog site serves as a console, so every link on it is dead",
    command: "an outbound provider write",
    exceptions: [
      "a bug report, incident note or pull request that quotes the dead host as the subject it is fixing",
      "a reply explaining to a person why the link they were sent does not open",
    ],
    id: "invalid-datadog-console-host",
    key: { kind: "grant" },
    lane: "journalled",
    notExceptions: [
      "the link came from a colleague's message and you are passing it on as it was, or you assume the host still works for this region — the reader still gets a dead link",
    ],
    reader: "src/outbound/invalidDatadogHost.ts",
    standing: "proposed",
  },
  // A double post is structurally impossible to repeat. Every post and reply reads its place first.
  {
    caught:
      "the same identity already said this in this channel or thread within 7 days — the same words, or the same first line — or the place could not be read to check",
    command: "a Slack post or reply",
    exceptions: [
      "a deliberate re-post the owner asked for, after the earlier copy was deleted and Slack's history has not caught up",
      "a recurring message whose first line is fixed by design and whose body changes, where the recurrence is the point",
    ],
    id: "repeat-send",
    key: { kind: "grant" },
    lane: "journalled",
    notExceptions: [
      "nobody replied to the first copy, so sending it again feels like a nudge, or the copy is buried in the channel and a repeat would surface it — it is still the same identity saying the same words twice",
    ],
    reader: "src/corpus/slack/writeGuardRepeat.ts",
    standing: "proposed",
  },
  // Rewording a reply several times per review thread under the owner's name is refused. A thread reply reads
  // its thread first.
  {
    caught:
      "this identity already replied in this review thread since anybody else last commented, so the next word is the reviewer's — or the thread could not be read to check",
    command: "slopweaver github thread reply",
    exceptions: [
      "a correction to this identity's own last reply that cannot be an edit, after that reply was deleted",
      "the reviewer answered somewhere else (a top-level comment, Slack) and asked for the reply to land in the thread",
    ],
    id: "repeat-thread-reply",
    key: { kind: "grant" },
    lane: "journalled",
    notExceptions: [
      "you thought of an addendum or clearer wording after your last reply while the reviewer has not answered — edit that reply instead",
    ],
    reader: "src/cli/commands/github/threadRepeatGuard.ts",
    standing: "proposed",
  },
] as const satisfies readonly EscapeHatch[];
