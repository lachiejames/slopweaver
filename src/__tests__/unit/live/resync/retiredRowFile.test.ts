/**
 * What `automation retire` does with the file at a retired managed resync id: removes it only when this install's
 * registrar recorded writing it, releasing that ownership, and leaves anything else where it stands.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap } from "../../../../lib/result.js";
import { readOwnedResyncIds, writeOwnedResyncIds } from "../../../../live/resync/ownershipRecord.js";
import { buildResyncPolicies } from "../../../../live/resync/policy.js";
import { resyncDefinitionFor } from "../../../../live/resync/registrationPlan.js";
import { settleRetiredResyncFile } from "../../../../live/resync/retiredRowFile.js";
import { stateHomePaths } from "../../../../stateHome.js";

const FOUR_HOURS = 4 * 60 * 60 * 1000;

const airtable = buildResyncPolicies({
  atlases: [
    { platform: "airtable", resyncCommand: "slopweaver atlas airtable sync", seated: true, windowMs: FOUR_HOURS },
  ],
  corpus: [],
}).policies[0]!;

const homes: string[] = [];

/** A throwaway home with an empty definition store, and the paths a test reads back. */
const sandbox = (): { home: string; file: string; ownedPath: string } => {
  const home = mkdtempSync(join(tmpdir(), "retired-row-file-"));
  homes.push(home);
  const paths = stateHomePaths({ home }).live.recipe;
  mkdirSync(paths.definitionsDir, { recursive: true });
  return { file: join(paths.definitionsDir, "resync-atlas-airtable.json"), home, ownedPath: paths.resyncOwnedJson };
};

afterEach(() => {
  homes.splice(0).forEach((home) => {
    rmSync(home, { force: true, recursive: true });
  });
});

describe("settleRetiredResyncFile", () => {
  it("removes a file the registrar recorded writing, and releases only that id's ownership", () => {
    const box = sandbox();
    writeFileSync(box.file, JSON.stringify(resyncDefinitionFor({ policy: airtable })));
    writeOwnedResyncIds({ ownedPath: box.ownedPath, recipeIds: ["resync-atlas-airtable", "resync-atlas-clerk"] });

    const settled = unwrap(settleRetiredResyncFile({ home: box.home, recipeId: "resync-atlas-airtable" }));

    expect(settled).toEqual({ file: "resync-atlas-airtable.json", kind: "removed" });
    expect(existsSync(box.file)).toBe(false);
    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual(["resync-atlas-clerk"]);
  });

  // The defect a review found: `retire` removed whatever file stood at a managed id, owned or not, so a row somebody
  // wrote by hand under the prefix was deleted by the very retirement that promises never to delete one.
  it("leaves a file no pass recorded writing, even one identical to what the registrar would write", () => {
    const box = sandbox();
    const row = JSON.stringify(resyncDefinitionFor({ policy: airtable }));
    writeFileSync(box.file, row);

    const settled = unwrap(settleRetiredResyncFile({ home: box.home, recipeId: "resync-atlas-airtable" }));

    expect(settled).toEqual({
      kind: "left",
      why: "no `register-resyncs` pass on this install recorded writing resync-atlas-airtable.json, so it is somebody's row — left in place",
    });
    expect(readFileSync(box.file, "utf8")).toBe(row);
  });

  it("leaves a file the parser refuses, even at an owned id", () => {
    const box = sandbox();
    writeFileSync(box.file, "{ not json");
    writeOwnedResyncIds({ ownedPath: box.ownedPath, recipeIds: ["resync-atlas-airtable"] });

    const settled = unwrap(settleRetiredResyncFile({ home: box.home, recipeId: "resync-atlas-airtable" }));

    expect(settled.kind).toBe("left");
    expect(readFileSync(box.file, "utf8")).toBe("{ not json");
    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual(["resync-atlas-airtable"]);
  });

  // A malformed ownership record read as owning nothing, so the line called a file the registrar may well have written
  // somebody's row. It is still left, and the record is not rewritten, but the line now says which record failed.
  it("leaves the file and says the ownership record could not be read, rather than calling the file somebody's", () => {
    const box = sandbox();
    const row = JSON.stringify(resyncDefinitionFor({ policy: airtable }));
    writeFileSync(box.file, row);
    writeFileSync(box.ownedPath, "{ not json");

    const settled = unwrap(settleRetiredResyncFile({ home: box.home, recipeId: "resync-atlas-airtable" }));

    expect(settled.kind).toBe("left");
    const { why } = settled as { readonly why: string };
    expect(why).toContain(`the ownership record at ${box.ownedPath} could not be read (`);
    expect(why).toContain("whether `register-resyncs` wrote resync-atlas-airtable.json is unknown — left in place");
    expect(why).not.toContain("somebody's row");
    expect(readFileSync(box.file, "utf8")).toBe(row);
    expect(readFileSync(box.ownedPath, "utf8")).toBe("{ not json");
  });

  it("releases an owned id whose file is already gone, so a repeat retirement converges", () => {
    const box = sandbox();
    writeOwnedResyncIds({ ownedPath: box.ownedPath, recipeIds: ["resync-atlas-airtable"] });

    const settled = unwrap(settleRetiredResyncFile({ home: box.home, recipeId: "resync-atlas-airtable" }));

    expect(settled).toEqual({ kind: "absent" });
    expect(readOwnedResyncIds({ ownedPath: box.ownedPath })).toEqual([]);
  });
});
