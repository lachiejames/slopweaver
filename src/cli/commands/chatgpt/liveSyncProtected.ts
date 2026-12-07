/**
 * Which listed conversations a live sync must never ask ChatGPT for, because the owner's protect list covers where
 * they are held — decided after the listing and before the first conversation request (`liveSyncFetch.ts`).
 *
 * Two sources feed it: the conversations the held-copy read already skipped (`liveSnapshotHeld.ts`), and every
 * listed conversation whose snapshot directory the protect list would refuse to hold, judged as a tree-write exactly
 * as `writeLiveSnapshot` judges it. The second is the one that matters for a chat the live copy does not hold yet:
 * it has no directory for the held-copy read to meet, and the write guard alone refuses only after ChatGPT answered.
 */
import { err, ok, type Result } from "#lib/result.js";
import type { OwnerProtectionResolver } from "../../../corpus/bronzeProtection.js";
import { type ChatgptSnapshotError, ChatgptSnapshotErrors } from "../../../corpus/chatgpt/liveSnapshotStore.errors.js";
import { conversationDir, type LiveSnapshotManifest } from "../../../corpus/chatgpt/liveSnapshotStore.js";
import { preflightCorpusAccesses } from "../../../corpus/corpusAccessGuard.js";
import type { ListedChatgptConversation } from "./listing.js";
import { type LiveSyncPlan, planLiveSync } from "./liveSyncPlan.js";

/**
 * The run's plan with every protected conversation left out of what it fetches and what it counts current.
 *
 * @param held the live copy's readable manifests as the run found them
 * @param listed every conversation the listing returned
 * @param protectedConversationIds the conversations the held-copy read skipped as covered
 * @param home the Slopweaver home whose protect registry applies, beside the account's own
 * @param protection an injected resolver, which a test supplies so it never reads the owner's own registry
 * @param root the live copy's root, `CorpusPaths.chatgptLive`
 * @returns the plan, or the refusal when the protect list cannot be read at all
 */
export function planUnprotected({
  held,
  listed,
  protectedConversationIds,
  home,
  protection,
  root,
}: {
  held: ReadonlyMap<string, LiveSnapshotManifest>;
  listed: readonly ListedChatgptConversation[];
  protectedConversationIds: ReadonlySet<string>;
  home: string;
  protection: OwnerProtectionResolver | undefined;
  root: string;
}): Result<LiveSyncPlan, ChatgptSnapshotError> {
  const judged = preflightCorpusAccesses({
    accesses: [],
    home,
    operation: { target: "the ChatGPT live snapshots", verb: "hold" },
    protection,
  });
  if (judged.isErr()) {
    return err(ChatgptSnapshotErrors.protectedPath({ lines: judged.error }));
  }
  const walk = judged.value;
  const blocked = new Set(protectedConversationIds);
  for (const one of listed) {
    if (walk.judgeTreeWrite({ path: conversationDir({ conversationId: one.id, root }) }).isErr()) {
      blocked.add(one.id);
    }
  }
  return ok(planLiveSync({ held, listed, protectedConversationIds: blocked }));
}
