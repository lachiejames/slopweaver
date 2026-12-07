/** Which listed chats a live sync leaves out because the owner's protect list covers where they would be held. */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { ListedChatgptConversation } from "../../../../../cli/commands/chatgpt/listing.js";
import { planUnprotected } from "../../../../../cli/commands/chatgpt/liveSyncProtected.js";
import { unwrap } from "../../../../../lib/result.js";
import { NO_PROTECTION, protectingOnly } from "../../../../noProtection.js";
import { tempDir, useTempDirs } from "../../../corpus/chatgpt/ingest/harness.js";

useTempDirs();

/** One listed chat. */
function listed({ id, updatedIso }: { id: string; updatedIso: string }): ListedChatgptConversation {
  return { createdIso: "2026-01-01T00:00:00.000Z", id, lane: "active", projectId: null, title: null, updatedIso };
}

const CHATS = [
  listed({ id: "chat-new", updatedIso: "2026-11-02T00:00:00.000Z" }),
  listed({ id: "chat-old", updatedIso: "2026-11-01T00:00:00.000Z" }),
];

describe("planUnprotected", () => {
  it("plans every listed chat when nothing is covered", () => {
    const home = tempDir();
    const root = join(home, "live");
    const plan = unwrap(
      planUnprotected({
        held: new Map(),
        home,
        listed: CHATS,
        protectedConversationIds: new Set(),
        protection: NO_PROTECTION,
        root,
      }),
    );
    expect(plan.toFetch.map((one) => one.id)).toEqual(["chat-new", "chat-old"]);
    expect(plan.protected).toBe(0);
  });

  it("leaves out a chat not held yet whose snapshot directory an entry covers", () => {
    const home = tempDir();
    const root = join(home, "live");
    const protection = protectingOnly({ mode: "no-access", path: join(root, "snapshots", "chat-new") });
    const plan = unwrap(
      planUnprotected({ held: new Map(), home, listed: CHATS, protectedConversationIds: new Set(), protection, root }),
    );
    expect(plan.toFetch.map((one) => one.id)).toEqual(["chat-old"]);
    expect(plan.protected).toBe(1);
  });

  it("leaves out a chat the held-copy read already skipped", () => {
    const home = tempDir();
    const root = join(home, "live");
    const plan = unwrap(
      planUnprotected({
        held: new Map(),
        home,
        listed: CHATS,
        protectedConversationIds: new Set(["chat-old"]),
        protection: NO_PROTECTION,
        root,
      }),
    );
    expect(plan.toFetch.map((one) => one.id)).toEqual(["chat-new"]);
    expect(plan.protected).toBe(1);
  });

  it("leaves out every listed chat when a read-only entry covers the whole live copy", () => {
    const home = tempDir();
    const root = join(home, "live");
    const protection = protectingOnly({ mode: "read-only", path: root });
    const plan = unwrap(
      planUnprotected({ held: new Map(), home, listed: CHATS, protectedConversationIds: new Set(), protection, root }),
    );
    expect(plan.toFetch).toEqual([]);
    expect(plan.protected).toBe(2);
  });
});
