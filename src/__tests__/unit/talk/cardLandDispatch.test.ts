import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { rowCarriesAnchor } from "../../../cli/commands/talk/cardLandDispatch.js";

describe("rowCarriesAnchor", () => {
  let dir = "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "card-dispatch-"));
    mkdirSync(join(dir, "archive"));
  });

  afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  it("is true for a live row whose front matter carries the anchor", () => {
    writeFileSync(join(dir, "work.md"), "---\nslug: work\nanchor: call:abc#1\n---\nbody\n");
    expect(rowCarriesAnchor({ anchor: "call:abc#1", dir, slug: "work" })).toBe(true);
  });

  it("is true for an archived row carrying the anchor as a JSON string", () => {
    writeFileSync(join(dir, "archive", "work.md"), '---\nanchor: "call:abc#1"\n---\nbody\n');
    expect(rowCarriesAnchor({ anchor: "call:abc#1", dir, slug: "work" })).toBe(true);
  });

  it("is false for a row that only mentions the anchor in its body", () => {
    writeFileSync(join(dir, "work.md"), "---\nslug: work\n---\nanchor: call:abc#1\n");
    expect(rowCarriesAnchor({ anchor: "call:abc#1", dir, slug: "work" })).toBe(false);
  });

  it("is false when no row sits on the slug", () => {
    expect(rowCarriesAnchor({ anchor: "call:abc#1", dir, slug: "missing" })).toBe(false);
  });
});
