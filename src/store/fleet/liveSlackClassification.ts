/**
 * The `live/slack` sub-tree of the state home, classified entry by entry — spread whole into
 * `./liveClassification.ts`'s `live` declaration at its place in path order, the way that table is spread into
 * `./authoredDirectories.ts`. Its own module because it is the one sub-tree of `live` with a register per entry:
 * the ask ledger, the turn markers, dispatches, reviews and the queues sit beside the bytes a read fetched, so
 * `live/slack` is `split` and every entry under it is named.
 */
import type { HomeDirectoryClassification } from "./authoredDirectories.js";
import { exact } from "./homeClassificationRow.js";

/** Every `live/slack` entry this installation has, in path order, the sub-tree's own `split` row first. */
export const LIVE_SLACK_CLASSIFICATION: readonly HomeDirectoryClassification[] = [
  exact({ because: "turn state beside the bytes a read fetched", directoryClass: "split", name: "live/slack" }),
  exact({
    because: "the ask-lifecycle ledger, now ledger `slack-asks`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/asks.jsonl",
  }),
  exact({
    because: "the latest `slack awaiting --write` reading, re-taken by the next",
    directoryClass: "scratch",
    name: "live/slack/awaiting.json",
  }),
  exact({ because: "the rapid-tag-burst queue", directoryClass: "authored", name: "live/slack/burst-queue.jsonl" }),
  exact({
    because: "thumbnails `slack channel-view` fetched, private and unredacted, which every read fetches again",
    directoryClass: "scratch",
    name: "live/slack/channel-media",
  }),
  exact({
    because:
      "every validated draft, now keyed `slack-checkpoint-drafts` and ledger `slack-checkpoint-log`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/checkpoints",
  }),
  exact({
    because:
      "every detective wave a turn planned, now keyed `slack-detective-waves`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/detectives",
  }),
  exact({
    because:
      "one dispatch record per ask, now keyed `slack-dispatches`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/dispatches",
  }),
  exact({
    because: "bodies `slack read-file` fetched — a huddle transcript among them — which Slack re-serves",
    directoryClass: "scratch",
    name: "live/slack/file-reads",
  }),
  exact({
    because: "the latest `slack finding-followups --write` reading, re-taken by the next",
    directoryClass: "scratch",
    name: "live/slack/finding-followups.json",
  }),
  exact({
    because: "per thread the bot sent into, the newest message a followup read already showed",
    directoryClass: "authored",
    name: "live/slack/followup-watermarks.json",
  }),
  exact({
    because:
      "the permanent ignore registry, now ledger `slack-ignored-asks`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/ignored-asks.jsonl",
  }),
  exact({
    because:
      "the conversation ignore registry, now ledger `slack-ignored-conversations`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/ignored-conversations.jsonl",
  }),
  exact({
    because: "the latest `slack owed --write` reading, re-taken by the next",
    directoryClass: "scratch",
    name: "live/slack/owed.json",
  }),
  exact({
    because:
      "where every post landed, now ledger `slack-placements`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/placements.jsonl",
  }),
  exact({
    because:
      "each ask's stages and card writes, now ledger `slack-progress`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/progress",
  }),
  exact({
    because: "the capture queue a listener appended",
    directoryClass: "authored",
    name: "live/slack/queue.jsonl",
  }),
  exact({
    because:
      "the recovery sweep's watermark, now singleton `slack-recovery-sweep`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/recovery-sweep.json",
  }),
  exact({
    because:
      "each review's locator, packet and verdict, now the `slack-review-*` keyed registers; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/reviews",
  }),
  exact({
    because:
      "every delete of a superseded answer, now ledger `slack-supersessions`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/supersessions.jsonl",
  }),
  exact({
    because: "attachments `slack read-thread` fetched, private and unredacted, which Slack re-serves",
    directoryClass: "scratch",
    name: "live/slack/thread-files",
  }),
  exact({
    because:
      "each turn's decisions about itself, now ledger `slack-turn-journal`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/turn-journal",
  }),
  exact({
    because:
      "each turn's completion signal, now keyed `slack-turn-markers`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/turn-markers",
  }),
  exact({
    because:
      "every witnessed message's outcome, now ledger `slack-witness-outcomes`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/witness-outcomes.jsonl",
  }),
  exact({
    because:
      "the threads being witnessed, now singleton `slack-witness-state`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/witness-state.json",
  }),
  exact({
    because:
      "each worker's statement of its session, now keyed `slack-worker-sessions`; imported once, and the store row is the authority",
    directoryClass: "authored",
    name: "live/slack/worker-sessions",
  }),
];
