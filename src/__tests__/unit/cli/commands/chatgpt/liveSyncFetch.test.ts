/**
 * `chatgpt live-sync`'s listing and reading legs together over a throwaway live root: a walk that stops names where
 * it stopped, plans nothing and leaves no carry, while a walk that completes is carried for the next run and its plan
 * is read. The listing walk and the GET edge are plain fakes passed in; the snapshot store and the carry are real.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { type ChatgptError, ChatgptErrors } from "../../../../../cli/commands/chatgpt/errors.js";
import type { ChatgptInventory } from "../../../../../cli/commands/chatgpt/listing.js";
import { readListingCarry } from "../../../../../cli/commands/chatgpt/liveSyncCarry.js";
import { fetchLeg, type LiveSyncFetchDeps } from "../../../../../cli/commands/chatgpt/liveSyncFetch.js";
import type { OwnerProtectionResolver } from "../../../../../corpus/bronzeProtection.js";
import { heldLiveManifests } from "../../../../../corpus/chatgpt/liveSnapshotHeld.js";
import { err, ok, type Result, unwrap } from "../../../../../lib/result.js";
import { NO_PROTECTION, protectingOnly, UNPROTECTED } from "../../../../noProtection.js";
import { tempDir, useTempDirs } from "../../../corpus/chatgpt/ingest/harness.js";
import { bodyOf, listed, NO_PACE, tableFetch, Y, Z } from "./liveSyncFakes.js";

useTempDirs();

const LISTED_AT = "2026-11-18T00:00:00.000Z";
const OPTIONS = { maxConversations: undefined, maxPages: 500, relist: false };

/**
 * The legs' edges over one listing answer.
 *
 * @param walk what the listing walk answers, after naming one page it asked for
 * @param protection the protect list the carry is judged against; none when omitted
 * @param walks every walk the leg started, appended to as each one starts
 * @returns the edges
 */
function depsOver({
  walk,
  protection = NO_PROTECTION,
  walks = [],
}: {
  walk: Result<ChatgptInventory, ChatgptError>;
  protection?: OwnerProtectionResolver;
  walks?: string[];
}): LiveSyncFetchDeps {
  return {
    backoff: () => Promise.resolve(),
    listInventory: ({ deps }) => {
      walks.push("walk");
      deps.onPage?.({ kind: "offset", lane: "archived", offset: 28 });
      return Promise.resolve(walk);
    },
    nowIso: () => LISTED_AT,
    pacer: NO_PACE,
    protection,
  };
}

describe("fetchLeg", () => {
  it("names where a stopped walk stopped, plans nothing and writes no carry", async () => {
    const root = join(tempDir(), "live");
    const refusal = ChatgptErrors.httpRefused({ path: "/backend-api/conversations?offset=28", status: 429 });
    const table = tableFetch({ answers: new Map() });
    const outcome = await fetchLeg({
      deps: depsOver({ walk: err(refusal) }),
      fetchText: table.fetchText,
      held: new Map(),
      home: tempDir(),
      listStartedIso: LISTED_AT,
      options: OPTIONS,
      protectedConversationIds: new Set(),
      root,
    });
    expect(outcome.stoppedBy!.message).toBe(refusal.message);
    expect(outcome.listingStoppedAt).toEqual({ kind: "offset", lane: "archived", offset: 28 });
    expect(outcome.planned).toBe(0);
    expect(table.asked).toEqual([]);
    expect(unwrap(readListingCarry({ ...UNPROTECTED, root }))).toBe(undefined);
  });

  it("stops before any listing when the owner's list marks the carry no-access, and reads nothing", async () => {
    const home = tempDir();
    const root = join(home, "live");
    const walks: string[] = [];
    const table = tableFetch({ answers: new Map() });
    const conversations = [listed({ id: Y, updatedIso: "2026-11-01T00:00:00.000Z" })];
    const protection = protectingOnly({ mode: "no-access", path: join(root, "listing-carry.json") });
    const outcome = await fetchLeg({
      deps: depsOver({ protection, walk: ok({ conversations, projects: [], repeats: 0, requests: 2 }), walks }),
      fetchText: table.fetchText,
      held: new Map(),
      home,
      listStartedIso: LISTED_AT,
      options: OPTIONS,
      protectedConversationIds: new Set(),
      root,
    });
    expect(outcome.stoppedBy!.code).toBe("CHATGPT_PROTECTED");
    expect(walks).toEqual([]);
    expect(outcome.read).toBe(0);
    expect(table.asked).toEqual([]);
  });

  it("reads nothing a completed walk planned when the owner's list marks the carry read-only", async () => {
    const home = tempDir();
    const root = join(home, "live");
    const path = join(root, "listing-carry.json");
    const table = tableFetch({ answers: new Map() });
    const conversations = [listed({ id: Y, updatedIso: "2026-11-01T00:00:00.000Z" })];
    const outcome = await fetchLeg({
      deps: depsOver({
        protection: protectingOnly({ mode: "read-only", path }),
        walk: ok({ conversations, projects: [], repeats: 0, requests: 2 }),
      }),
      fetchText: table.fetchText,
      held: new Map(),
      home,
      listStartedIso: LISTED_AT,
      options: OPTIONS,
      protectedConversationIds: new Set(),
      root,
    });
    expect(outcome.stoppedBy!.message).toContain(`it would write to ${path}`);
    expect(outcome.read).toBe(0);
    expect(table.asked).toEqual([]);
    expect(existsSync(path)).toBe(false);
  });

  it("carries a completed walk for the next run and reads what it planned", async () => {
    const root = join(tempDir(), "live");
    const table = tableFetch({
      answers: new Map<string, Result<string, ChatgptError>>([
        [`/backend-api/conversation/${Y}`, ok(bodyOf({ name: "conv-y", text: "why" }))],
      ]),
    });
    const conversations = [listed({ id: Y, updatedIso: "2026-11-01T00:00:00.000Z" })];
    const outcome = await fetchLeg({
      deps: depsOver({ walk: ok({ conversations, projects: [], repeats: 0, requests: 2 }) }),
      fetchText: table.fetchText,
      held: new Map(),
      home: tempDir(),
      listStartedIso: LISTED_AT,
      options: OPTIONS,
      protectedConversationIds: new Set(),
      root,
    });
    expect(outcome.stoppedBy).toBe(undefined);
    expect(outcome.listingStoppedAt).toBe(undefined);
    expect(outcome.listedSinceIso).toBe(undefined);
    expect(outcome.listingRequests).toBe(2);
    expect(outcome.read).toBe(1);
    expect([...unwrap(heldLiveManifests({ ...UNPROTECTED, root })).manifests.keys()]).toEqual([Y]);
    expect(unwrap(readListingCarry({ ...UNPROTECTED, root }))).toEqual({
      conversations,
      walkStartedIso: LISTED_AT,
      wholeWalkStartedIso: LISTED_AT,
    });
  });

  it("never asks ChatGPT for a listed chat the protect list covers, and counts it protected", async () => {
    const root = join(tempDir(), "live");
    const table = tableFetch({
      answers: new Map<string, Result<string, ChatgptError>>([
        [`/backend-api/conversation/${Z}`, ok(bodyOf({ name: "conv-z", text: "zed" }))],
      ]),
    });
    const conversations = [
      listed({ id: Y, updatedIso: "2026-11-03T00:00:00.000Z" }),
      listed({ id: Z, updatedIso: "2026-11-01T00:00:00.000Z" }),
    ];
    const outcome = await fetchLeg({
      deps: depsOver({ walk: ok({ conversations, projects: [], repeats: 0, requests: 2 }) }),
      fetchText: table.fetchText,
      held: new Map(),
      home: tempDir(),
      listStartedIso: LISTED_AT,
      options: OPTIONS,
      protectedConversationIds: new Set([Y]),
      root,
    });
    expect(table.asked).toEqual([`/backend-api/conversation/${Z}`]);
    expect(outcome.protected).toBe(1);
    expect(outcome.planned).toBe(1);
    expect(outcome.read).toBe(1);
  });

  it("never asks for a chat not held yet whose snapshot directory the protect list covers", async () => {
    const home = tempDir();
    const root = join(home, "live");
    const table = tableFetch({
      answers: new Map<string, Result<string, ChatgptError>>([
        [`/backend-api/conversation/${Y}`, ok(bodyOf({ name: "conv-y", text: "why" }))],
        [`/backend-api/conversation/${Z}`, ok(bodyOf({ name: "conv-z", text: "zed" }))],
      ]),
    });
    const conversations = [
      listed({ id: Y, updatedIso: "2026-11-03T00:00:00.000Z" }),
      listed({ id: Z, updatedIso: "2026-11-01T00:00:00.000Z" }),
    ];
    const protection = protectingOnly({ mode: "no-access", path: join(root, "snapshots", Y) });
    const outcome = await fetchLeg({
      deps: depsOver({ protection, walk: ok({ conversations, projects: [], repeats: 0, requests: 2 }) }),
      fetchText: table.fetchText,
      held: new Map(),
      home,
      listStartedIso: LISTED_AT,
      options: OPTIONS,
      protectedConversationIds: new Set(),
      root,
    });
    expect(table.asked).toEqual([`/backend-api/conversation/${Z}`]);
    expect(outcome.stoppedBy).toBe(undefined);
    expect(outcome.protected).toBe(1);
    expect(existsSync(join(root, "snapshots", Y))).toBe(false);
  });
});
