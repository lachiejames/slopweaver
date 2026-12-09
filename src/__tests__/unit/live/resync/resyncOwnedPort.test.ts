/**
 * The resync ownership record over the store (`live/resync/resyncOwnedPort.ts`), over the in-memory singleton store
 * with the REAL decoder and the REAL one-time import of `live/recipe/resync-owned.json`: imported once, an unreadable
 * record refused rather than read as an empty set, an outage that never reads the retired file, and a replacement
 * that loses its compare-and-set refused once.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { decodeResyncOwned, ownedDocumentOf } from "../../../../live/resync/ownershipRecord.js";
import { resyncOwnedImport } from "../../../../live/resync/resyncOwnedHomeImport.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryResyncOwnedPort, unavailableResyncOwnedPort } from "../../../recipeStore/resyncOwnedFake.js";
import { memorySingletonStore } from "../../../singletonRegisterFixture.js";

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "resync-owned-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Write the retired ownership file, as a build before the move did. */
function retiredOwnership({ text }: { text: string }): string {
  const path = stateHomePaths({ home }).live.recipe.resyncOwnedJson;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
  return path;
}

describe("the ownership record", () => {
  it("reads a fresh install as owning nothing, with no revision to pin to", async () => {
    expect(unwrap(await memoryResyncOwnedPort().read({ home }))).toEqual({ recipeIds: [], revision: undefined });
  });

  it("imports the retired file once, sorted, and a later change to the file is ignored", async () => {
    const path = retiredOwnership({ text: JSON.stringify({ recipeIds: ["resync-b", "resync-a"], schemaVersion: 1 }) });
    const port = memoryResyncOwnedPort();
    expect(unwrap(await port.read({ home }))).toEqual({ recipeIds: ["resync-a", "resync-b"], revision: 1 });
    writeFileSync(path, JSON.stringify({ recipeIds: ["resync-z"], schemaVersion: 1 }), "utf8");
    expect(unwrap(await port.read({ home })).recipeIds).toEqual(["resync-a", "resync-b"]);
  });

  it("refuses a retired file that is not an ownership record rather than reading it as owning nothing", async () => {
    retiredOwnership({ text: JSON.stringify({ owned: [] }) });
    const error = unwrapErr(await memoryResyncOwnedPort().read({ home }));
    expect(error.code).toBe("RESYNC_OWNED_INVALID");
    expect(error.message).toContain("(it holds no `recipeIds` list)");
  });

  it("refuses an entry that is not a string rather than dropping an id the registrar wrote", () => {
    const error = unwrapErr(decodeResyncOwned({ source: "here", value: { recipeIds: ["resync-a", 7] } }));
    expect(error.message).toContain("a `recipeIds` entry is not a string");
  });

  it("refuses a retired file that is not JSON", () => {
    retiredOwnership({ text: "{" });
    expect(unwrapErr(resyncOwnedImport({ home })).code).toBe("RESYNC_OWNED_INVALID");
  });

  it("replaces the whole set by compare-and-set, sorted and once each", async () => {
    const store = memorySingletonStore();
    const port = memoryResyncOwnedPort({ store });
    unwrap(await port.replace({ expectedRevision: undefined, home, recipeIds: ["resync-b", "resync-a", "resync-b"] }));
    expect(unwrap(await port.read({ home }))).toEqual({ recipeIds: ["resync-a", "resync-b"], revision: 1 });
    expect(ownedDocumentOf({ recipeIds: ["b", "a"] })).toEqual({ recipeIds: ["a", "b"], schemaVersion: 1 });
  });
});

describe("an outage and a lost compare-and-set", () => {
  it("answers an outage as the typed refusal, never the retired file's ids", async () => {
    retiredOwnership({ text: JSON.stringify({ recipeIds: ["resync-a"], schemaVersion: 1 }) });
    const error = unwrapErr(await unavailableResyncOwnedPort().read({ home }));
    expect(error.code).toBe("RESYNC_OWNED_STORE_UNAVAILABLE");
    expect(error.message).toContain("nothing was read from or written to the retired file");
  });

  it("refuses a replacement pinned to a revision another writer moved past, and writes nothing", async () => {
    const store = memorySingletonStore();
    const port = memoryResyncOwnedPort({ store });
    unwrap(await port.replace({ expectedRevision: undefined, home, recipeIds: ["resync-a"] }));
    unwrap(await port.replace({ expectedRevision: 1, home, recipeIds: ["resync-b"] }));
    const error = unwrapErr(await port.replace({ expectedRevision: 1, home, recipeIds: ["resync-c"] }));
    expect(error.code).toBe("RESYNC_OWNED_REVISION_CONFLICT");
    expect(unwrap(await port.read({ home }))).toEqual({ recipeIds: ["resync-b"], revision: 2 });
  });

  it("refuses a first replacement when another writer created the row first", async () => {
    const port = memoryResyncOwnedPort();
    unwrap(await port.replace({ expectedRevision: undefined, home, recipeIds: ["resync-a"] }));
    const error = unwrapErr(await port.replace({ expectedRevision: undefined, home, recipeIds: ["resync-b"] }));
    expect(error.code).toBe("RESYNC_OWNED_REVISION_CONFLICT");
    expect(error.message).toContain("expected revision 0");
  });
});
