/**
 * The live copy's snapshot store: the manifest names the body written whole under its own hash, a newer body replaces
 * the old one, and anything that does not stand as written refuses the whole copy rather than being passed over.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  heldLiveManifests,
  heldLiveSnapshots,
  liveSnapshotSkipWarnings,
} from "../../../../corpus/chatgpt/liveSnapshotHeld.js";
import {
  type ChatgptSnapshotError,
  ChatgptSnapshotErrors,
} from "../../../../corpus/chatgpt/liveSnapshotStore.errors.js";
import { type LiveSnapshotManifest, readLiveManifest } from "../../../../corpus/chatgpt/liveSnapshotStore.js";
import { writeLiveSnapshot } from "../../../../corpus/chatgpt/liveSnapshotWrite.js";
import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { chatId } from "../../../chatgptFixture.js";
import { protectingOnly, UNPROTECTED } from "../../../noProtection.js";
import { tempDir, useTempDirs } from "./ingest/harness.js";

useTempDirs();

const ID = chatId({ name: "conv-y" });

/** The problems an unreadable refusal names; any other refusal fails the test here, never a silent empty list. */
function problemsOf({ error }: { error: ChatgptSnapshotError }): readonly string[] {
  if (error.code !== "LIVE_SNAPSHOT_UNREADABLE") {
    throw new Error(`expected LIVE_SNAPSHOT_UNREADABLE, got ${error.code}: ${error.message}`);
  }
  return error.problems;
}

/** Hold one body for {@link ID} under `root`. */
function hold({ root, elementText }: { root: string; elementText: string }): LiveSnapshotManifest {
  return unwrap(
    writeLiveSnapshot({
      ...UNPROTECTED,
      bodyUpdatedIso: "2026-11-17T00:00:00.000Z",
      conversationId: ID,
      elementText,
      fetchedAtIso: "2026-11-17T01:00:00.000Z",
      listedUpdatedIso: "2026-11-17T00:00:00.000Z",
      root,
    }),
  );
}

describe("writeLiveSnapshot and heldLiveSnapshots", () => {
  it("holds the body as a one-element array at 0600 under its hash, and reads it back", () => {
    const root = join(tempDir(), "live");
    const manifest = hold({ elementText: '{"a":1}', root });
    const file = join(root, "snapshots", ID, `${manifest.bodyHash}.json`);
    expect(readFileSync(file, "utf8")).toBe('[{"a":1}]\n');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(manifest.bytes).toBe(10);
    expect(unwrap(heldLiveSnapshots({ ...UNPROTECTED, root })).snapshots).toEqual([{ file, manifest }]);
    expect(unwrap(readLiveManifest({ conversationId: ID, root }))).toEqual(manifest);
  });

  it("replaces the body a newer one supersedes and removes the old", () => {
    const root = join(tempDir(), "live");
    const first = hold({ elementText: '{"a":1}', root });
    const second = hold({ elementText: '{"a":2}', root });
    expect(second.bodyHash).not.toBe(first.bodyHash);
    expect(existsSync(join(root, "snapshots", ID, `${first.bodyHash}.json`))).toBe(false);
    expect(unwrap(heldLiveSnapshots({ ...UNPROTECTED, root })).snapshots.map((one) => one.manifest.bodyHash)).toEqual([
      second.bodyHash,
    ]);
  });

  it("reads nothing held as empty, and refuses an id that is not a conversation's", () => {
    const root = join(tempDir(), "live");
    expect(unwrap(heldLiveSnapshots({ ...UNPROTECTED, root })).snapshots).toEqual([]);
    expect(unwrap(readLiveManifest({ conversationId: ID, root }))).toBe(undefined);
    const refused = unwrapErr(
      writeLiveSnapshot({
        ...UNPROTECTED,
        bodyUpdatedIso: null,
        conversationId: "../escape",
        elementText: "{}",
        fetchedAtIso: "2026-11-17T01:00:00.000Z",
        listedUpdatedIso: null,
        root,
      }),
    );
    expect(refused.code).toBe("LIVE_SNAPSHOT_WRITE_FAILED");
    expect(existsSync(root)).toBe(false);
  });

  it("refuses a live copy it cannot list rather than reading it as none held", () => {
    const root = join(tempDir(), "live");
    hold({ elementText: '{"a":1}', root });
    chmodSync(root, 0o000);
    try {
      expect(unwrapErr(heldLiveSnapshots({ ...UNPROTECTED, root })).code).toBe("LIVE_SNAPSHOT_UNREADABLE");
      expect(unwrapErr(heldLiveManifests({ ...UNPROTECTED, root })).code).toBe("LIVE_SNAPSHOT_UNREADABLE");
      expect(unwrapErr(readLiveManifest({ conversationId: ID, root })).code).toBe("LIVE_SNAPSHOT_UNREADABLE");
    } finally {
      chmodSync(root, 0o700);
    }
  });

  it("reads every manifest without its body, and refuses a directory not named for a conversation", () => {
    const root = join(tempDir(), "live");
    const manifest = hold({ elementText: '{"a":1}', root });
    writeFileSync(join(root, "snapshots", ID, `${manifest.bodyHash}.json`), '[{"a":9}]\n');
    expect([...unwrap(heldLiveManifests({ ...UNPROTECTED, root })).manifests]).toEqual([[ID, manifest]]);
    mkdirSync(join(root, "snapshots", "not-a-chat"));
    const problems = [`${join(root, "snapshots", "not-a-chat")} is not named for a conversation`];
    expect(unwrapErr(heldLiveManifests({ ...UNPROTECTED, root }))).toEqual(
      ChatgptSnapshotErrors.unreadable({ problems, root }),
    );
  });

  it("refuses a manifest whose body is missing or resized, never reading that chat as held", () => {
    const root = join(tempDir(), "live");
    const manifest = hold({ elementText: '{"a":1}', root });
    const body = join(root, "snapshots", ID, `${manifest.bodyHash}.json`);
    writeFileSync(body, '[{"a":12345}]\n');
    expect(problemsOf({ error: unwrapErr(heldLiveManifests({ ...UNPROTECTED, root })) })).toEqual([
      `${body} no longer holds the bytes its manifest names`,
    ]);
    unlinkSync(body);
    expect(problemsOf({ error: unwrapErr(heldLiveManifests({ ...UNPROTECTED, root })) })).toEqual([
      `${body}, which its manifest names, will not read`,
    ]);
  });

  it("reads a directory whose first write died before its manifest as holding nothing, and a later write publishes", () => {
    const root = join(tempDir(), "live");
    mkdirSync(join(root, "snapshots", ID), { recursive: true });
    writeFileSync(join(root, "snapshots", ID, `${"a".repeat(64)}.json`), '[{"a":1}]\n');
    expect(unwrap(heldLiveManifests({ ...UNPROTECTED, root })).manifests.size).toBe(0);
    expect(unwrap(heldLiveSnapshots({ ...UNPROTECTED, root })).snapshots).toEqual([]);
    expect(unwrap(readLiveManifest({ conversationId: ID, root }))).toBe(undefined);
    const manifest = hold({ elementText: '{"a":1}', root });
    expect(unwrap(heldLiveSnapshots({ ...UNPROTECTED, root })).snapshots.map((one) => one.manifest)).toEqual([
      manifest,
    ]);
  });

  it("refuses the whole copy for a rewritten body, a manifest naming another chat, or a stray directory", () => {
    const root = join(tempDir(), "live");
    const manifest = hold({ elementText: '{"a":1}', root });
    writeFileSync(join(root, "snapshots", ID, `${manifest.bodyHash}.json`), '[{"a":9}]\n');
    expect(problemsOf({ error: unwrapErr(heldLiveSnapshots({ ...UNPROTECTED, root })) })).toEqual([
      `${join(root, "snapshots", ID, `${manifest.bodyHash}.json`)} no longer holds the bytes its manifest names`,
    ]);
    const other = chatId({ name: "conv-z" });
    mkdirSync(join(root, "snapshots", other));
    writeFileSync(join(root, "snapshots", other, "manifest.json"), JSON.stringify(manifest));
    mkdirSync(join(root, "snapshots", "not-a-chat"));
    const problems = problemsOf({ error: unwrapErr(heldLiveSnapshots({ ...UNPROTECTED, root })) });
    expect(problems.length).toBe(3);
    expect(problems.filter((line) => line.includes(`manifest names conversation ${ID}`)).length).toBe(1);
    expect(problems.filter((line) => line.includes("is not named for a conversation")).length).toBe(1);
  });
});

describe("the owner's protect list over the bulk reads", () => {
  it("refuses both reads when an entry covers the live root, before any snapshot that does not stand is met", () => {
    const home = tempDir();
    const root = join(home, "live");
    hold({ elementText: '{"a":1}', root });
    // A stray directory the unprotected read refuses as unreadable: the protect refusal must win, so nothing was opened.
    mkdirSync(join(root, "snapshots", "not-a-chat"));
    const protection = protectingOnly({ mode: "no-access", path: root });
    for (const refused of [
      unwrapErr(heldLiveSnapshots({ home, protection, root })),
      unwrapErr(heldLiveManifests({ home, protection, root })),
    ]) {
      expect(refused.code).toBe("LIVE_SNAPSHOT_PROTECTED");
      expect(refused.message).toContain("refusing to read the ChatGPT live snapshots");
      expect(refused.message).toContain(join(root, "snapshots"));
    }
  });

  it("refuses a covered root that holds nothing yet, never reading it as an empty live copy", () => {
    const home = tempDir();
    const root = join(home, "live");
    const protection = protectingOnly({ mode: "no-access", path: home });
    expect(unwrapErr(heldLiveManifests({ home, protection, root })).code).toBe("LIVE_SNAPSHOT_PROTECTED");
  });

  it("skips and names a covered chat left unopened, though it does not stand, and reads the rest", () => {
    const home = tempDir();
    const root = join(home, "live");
    const manifest = hold({ elementText: '{"a":1}', root });
    const other = chatId({ name: "conv-z" });
    const covered = join(root, "snapshots", other);
    mkdirSync(covered);
    writeFileSync(join(covered, "manifest.json"), "not json");
    const protection = protectingOnly({ mode: "no-access", path: covered });
    const entry = {
      addedIso: "2026-01-01T00:00:00.000Z",
      mode: "no-access" as const,
      path: covered,
      why: "a synthetic fixture entry",
    };
    const skipped = [{ conversationId: other, entry, path: covered }];
    const snapshots = unwrap(heldLiveSnapshots({ home, protection, root }));
    expect(snapshots.snapshots.map((one) => one.manifest)).toEqual([manifest]);
    expect(snapshots.protectedSkipped).toEqual(skipped);
    const manifests = unwrap(heldLiveManifests({ home, protection, root }));
    expect([...manifests.manifests.keys()]).toEqual([ID]);
    expect(manifests.protectedSkipped).toEqual(skipped);
    expect(liveSnapshotSkipWarnings({ protectedSkipped: skipped })).toEqual([
      `NOT READ, protected by the owner's list: ChatGPT live conversation ${other} at ${covered} [no-access]`,
    ]);
  });

  it("skips a chat whose manifest alone, or whose named body alone, an entry covers", () => {
    const home = tempDir();
    const root = join(home, "live");
    const manifest = hold({ elementText: '{"a":1}', root });
    const directory = join(root, "snapshots", ID);
    for (const path of [join(directory, "manifest.json"), join(directory, `${manifest.bodyHash}.json`)]) {
      const protection = protectingOnly({ mode: "no-access", path });
      const read = unwrap(heldLiveSnapshots({ home, protection, root }));
      expect(read.snapshots).toEqual([]);
      expect(read.protectedSkipped.map((skip) => [skip.conversationId, skip.path])).toEqual([[ID, path]]);
      expect(unwrap(heldLiveManifests({ home, protection, root })).manifests.size).toBe(0);
    }
  });
});
