/*
 * What `github pr review-prepare` reads from disk before it builds a packet: the body, the outgoing comments, the
 * images and the cited evidence, each from a real file written into a throwaway directory, and the file it names
 * when one cannot be read. Synthetic values only.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseGithubPrReviewPrepareArgs } from "../../../../../cli/commands/github/prDescriptionReviewCore.js";
import { readPrepareInputs } from "../../../../../cli/commands/github/prDescriptionReviewPrepareInputs.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";

describe("readPrepareInputs", () => {
  let root: string;
  let home: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sw-prepare-inputs-"));
    home = join(root, "home");
    mkdirSync(home);
    writeFileSync(join(root, "body.md"), "Counts each widget once.\n");
    writeFileSync(
      join(root, "comments.json"),
      '[{"path":"src/count.ts","line":1,"body":"💡 Reads each widget once."}]\n',
    );
    writeFileSync(join(root, "ruling.md"), "The owner approved the change.\n");
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  /** The parsed prepare arguments over the directory's files, with `--evidence` naming `evidence` when given. */
  function argsOver({ bodyFile, evidence }: { bodyFile: string; evidence?: string }) {
    const cited = evidence === undefined ? [] : ["--evidence", evidence];
    const rest = ["--repo", "acme/widgets", "--base", "main", "--branch", "fix-the-widget", "--title", "fix: a title"];
    const files = ["--body-file", bodyFile, "--comments", join(root, "comments.json"), "--new", ...cited];
    return unwrap(parseGithubPrReviewPrepareArgs({ rest: [...rest, ...files] }));
  }

  it("reads the body, the outgoing comments and each cited evidence file, with no images unless named", () => {
    const args = argsOver({ bodyFile: join(root, "body.md"), evidence: join(root, "ruling.md") });
    const inputs = unwrap(readPrepareInputs({ args, home }));
    expect([inputs.body, inputs.comments, inputs.evidence, inputs.images]).toStrictEqual([
      "Counts each widget once.\n",
      [{ body: "💡 Reads each widget once.", line: 1, path: "src/count.ts" }],
      [{ contents: "The owner approved the change.\n", name: "ruling.md" }],
      [],
    ]);
  });

  it("names the body file it could not read", () => {
    const missing = join(root, "absent.md");
    const failure = unwrapErr(readPrepareInputs({ args: argsOver({ bodyFile: missing }), home }));
    expect([failure.code, failure.message.includes(missing)]).toStrictEqual(["INPUT_UNREADABLE", true]);
  });
});
