/**
 * `github pr review-status` end to end over a real checkout, a real rules tree and a real receipt store: it names the
 * receipt the gate decided on, each bound field's receipt and live value, and the same answer the write verbs' gate
 * gives, while writing nothing. Only the live read is a fixture, a plain function handed in through the deps seam.
 */
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { descriptionImagesOf } from "../../../../../cli/commands/github/descriptionReviewCheck.js";
import type { DescriptionReviewStatusReport } from "../../../../../cli/commands/github/prDescriptionReviewStatusCore.js";
import {
  type GithubPrReviewStatusDeps,
  runGithubPrReviewStatus,
} from "../../../../../cli/commands/github/prDescriptionReviewStatusRun.js";
import { err, ok, unwrap, unwrapErr } from "../../../../../lib/result.js";
import { DescriptionReviewErrors } from "../../../../../outbound/github/descriptionReviewErrors.js";
import {
  type DescriptionUnderReview,
  descriptionManifestFor,
  requireCleanDescriptionReview,
} from "../../../../../outbound/github/descriptionReviewGate.js";
import type { LiveDescription } from "../../../../../outbound/github/descriptionReviewLiveRead.js";
import { postedRoundCarriedNotice } from "../../../../../outbound/github/descriptionReviewPostedRound.js";
import { writeReceiptOnce } from "../../../../../outbound/github/descriptionReviewStore.js";
import {
  DESCRIPTION_RULE_FILES,
  type DescriptionReviewComment,
  type ExistingPullRequestComment,
} from "../../../../../outbound/github/descriptionReviewTypes.js";
import { EXAMPLE_PR_FORM } from "../../../../../outbound/github/formExample.js";
import { renderPrBody } from "../../../../../outbound/github/render.js";
import { gitInTemp } from "../../../../tempGitRepo.js";
import { formOf, TESTS_ONLY_BODY } from "../../../../unit/outbound/github/fixtures.js";
import {
  commitAll,
  type DescriptionReviewWorld,
  descriptionReviewWorld,
  IDENTITY,
  ON_THE_PR,
} from "./prDescriptionReviewWorld.js";

/** A C3 description with no screenshot in either proof slot, so no upload receipt is needed to bind its images. */
const FORM = formOf({ body: TESTS_ONLY_BODY });
const LIVE_BODY = unwrap(renderPrBody({ form: FORM }));

let world: DescriptionReviewWorld;

/** Every live read the verb asked for, in order. */
let reads: number[];

/** What the live read answers; a test replaces a field to move the pull request on GitHub. */
let live: LiveDescription;

/** Every line the verb printed and every diagnostic it wrote. */
let printed: string[];
let diagnostics: string[];

beforeEach(() => {
  world = descriptionReviewWorld();
  // The verb reads `origin/<base>`, as a write does; the world's checkout has no remote, so point one at main.
  gitInTemp({ args: ["update-ref", "refs/remotes/origin/main", "main"], cwd: world.repo });
  reads = [];
  printed = [];
  diagnostics = [];
  live = {
    baseBranch: "main",
    body: LIVE_BODY,
    comments: [ON_THE_PR],
    draft: true,
    headBranch: "feature",
    headSha: gitInTemp({ args: ["rev-parse", "feature"], cwd: world.repo }),
    title: FORM.title,
  };
});

afterEach(() => {
  world.cleanUp();
});

/** The status verb's deps inside the world: the live read answers from `live`, every line is captured. */
function deps(): GithubPrReviewStatusDeps {
  return {
    cwd: world.repo,
    installedRulesRoot: world.described().installedRulesRoot,
    out: ({ line }) => {
      printed.push(line);
    },
    readLive: ({ number }) => {
      reads.push(number);
      return Promise.resolve(ok(live));
    },
    writeDiagnostic: ({ line }) => {
      diagnostics.push(line);
    },
  };
}

/** The description a write posting no comments would send for the live pull request as it stands now. */
function liveDescription(): DescriptionUnderReview {
  return world.described({
    baseRef: "origin/main",
    body: live.body,
    comments: [],
    existingComments: live.comments,
    headRef: live.headSha,
    title: live.title,
  });
}

/** Store a receipt over the description as it stands now, with the verdict given. */
function storeReceipt({ verdict }: { verdict: "CLEAN" | "BROKEN" }): string {
  const { manifest, writeManifestSha256: manifestSha256 } = unwrap(
    descriptionManifestFor({ description: liveDescription() }),
  );
  const receiptId = `receipt-${verdict.toLowerCase()}`;
  unwrap(
    writeReceiptOnce({
      home: world.home,
      receipt: {
        manifest,
        manifestSha256,
        preparationId: "prep-1",
        preparedBy: null,
        receiptId,
        recordedAtIso: "2026-11-17T01:00:00.000Z",
        recordedBy: null,
        reviewId: "pass-1",
        reviewer: "codex",
        schemaVersion: 2,
        summary: verdict === "CLEAN" ? "Every claim holds." : "The body claims a test that does not exist.",
        verdict,
      },
    }),
  );
  return receiptId;
}

/** The walkthrough comment a self-review round posts, exactly as the review read it. */
const WALKTHROUGH: DescriptionReviewComment = {
  body: "💡 The guard moved so both boards share one count.",
  line: 1,
  path: "src/widget.ts",
};

/** That walkthrough as GitHub holds it once the push posted it, in review `PRR_9`. */
const POSTED_WALKTHROUGH: ExistingPullRequestComment = {
  authorLogin: "quillfeather",
  body: WALKTHROUGH.body,
  createdAtIso: "2026-11-17T02:00:00Z",
  id: "RC_9",
  kind: "review-comment",
  originalLine: WALKTHROUGH.line,
  path: WALKTHROUGH.path,
  pullRequestReviewId: "PRR_9",
  supersededByThisWrite: false,
  threadId: "T_9",
  threadResolved: false,
  updatedAtIso: "2026-11-17T02:00:00Z",
  url: "https://github.com/acme/widgets/pull/7#discussion_r9",
};

/**
 * Store a CLEAN schema-5 receipt over the description as it stood BEFORE the push: the walkthrough as the write's own
 * outgoing comment, and the comments then on the pull request, copied as the reviewer read them.
 */
function storeWalkthroughReceipt(): string {
  const before = world.described({
    baseRef: "origin/main",
    body: live.body,
    comments: [WALKTHROUGH],
    existingComments: [ON_THE_PR],
    headRef: live.headSha,
    title: live.title,
  });
  const reading = unwrap(descriptionManifestFor({ description: before }));
  const receiptId = "receipt-walkthrough";
  unwrap(
    writeReceiptOnce({
      home: world.home,
      receipt: {
        historicalReviewThreadIds: [],
        manifest: reading.manifest,
        manifestSha256: reading.writeManifestSha256,
        preparationId: "prep-walkthrough",
        preparedBy: null,
        receiptId,
        recordedAtIso: "2026-11-17T01:30:00.000Z",
        recordedBy: null,
        reviewId: "pass-walkthrough",
        reviewedExistingComments: [ON_THE_PR],
        reviewedTreeDelta: reading.change.entries,
        reviewer: "codex",
        schemaVersion: 5,
        summary: "Every claim holds.",
        verdict: "CLEAN",
      },
    }),
  );
  return receiptId;
}

/** Run the verb as `--json` over the world's home, and read its report back. */
async function statusJson(): Promise<{ exit: number; report: DescriptionReviewStatusReport }> {
  const rest = ["--repo", "acme/widgets", "--number", "7", "--json", "--home", world.home];
  const exit = await runGithubPrReviewStatus({ deps: deps(), rest });
  return { exit, report: JSON.parse(printed.join("\n")) as DescriptionReviewStatusReport };
}

/** Each field's comparison, keyed by field. */
function comparisons({ report }: { report: DescriptionReviewStatusReport }): Record<string, string> {
  return Object.fromEntries(report.fields.map((row) => [row.field, row.comparison]));
}

/** Every file under the world's home, relative, sorted: what a read-only verb must leave as it found. */
function homeFiles(): string[] {
  return readdirSync(world.home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(world.home.length + 1))
    .toSorted();
}

/** The fixed order the report lists its fields in. */
const ORDER = ["repository", "title", "body", "comments", "existingComments", "images", "rules", "changeSet"];

/** Every field the report compares, matching. */
const ALL_MATCH = {
  body: "match",
  changeSet: "match",
  comments: "match",
  existingComments: "match",
  images: "match",
  repository: "match",
  rules: "match",
  title: "match",
};

describe("github pr review-status — a receipt that still carries", () => {
  it("names the exact CLEAN receipt, matches every field, exits 0 and agrees with the gate", async () => {
    const receiptId = storeReceipt({ verdict: "CLEAN" });
    const { exit, report } = await statusJson();
    expect([exit, report.verdict, report.carries]).toStrictEqual([0, "exact", true]);
    expect(report.receipt).toStrictEqual({
      manifestSha256: report.liveManifestSha256,
      receiptId,
      recordedAtIso: "2026-11-17T01:00:00.000Z",
      role: "matched",
      verdict: "CLEAN",
    });
    expect(comparisons({ report })).toStrictEqual(ALL_MATCH);
    expect(report.fields.every((row) => row.receiptValue === row.liveValue)).toBe(true);
    const admitted = unwrap(requireCleanDescriptionReview({ description: liveDescription(), home: world.home }));
    expect([admitted.kind, admitted.receipt.receiptId]).toStrictEqual(["exact", receiptId]);
  });

  it("still carries after a rebase onto a moved base that leaves the change's content alone", async () => {
    const receiptId = storeReceipt({ verdict: "CLEAN" });
    gitInTemp({ args: ["checkout", "--quiet", "main"], cwd: world.repo });
    writeFileSync(join(world.repo, "src", "other.ts"), "export const other = 2;\n");
    commitAll({ message: "move other", repo: world.repo });
    gitInTemp({ args: ["update-ref", "refs/remotes/origin/main", "main"], cwd: world.repo });
    gitInTemp({ args: ["checkout", "--quiet", "feature"], cwd: world.repo });
    gitInTemp({ args: [...IDENTITY, "rebase", "--quiet", "main"], cwd: world.repo });
    const rebased = gitInTemp({ args: ["rev-parse", "feature"], cwd: world.repo });
    expect(rebased).not.toBe(live.headSha);
    live = { ...live, headSha: rebased };
    const { exit, report } = await statusJson();
    expect([exit, report.verdict, report.receipt!.receiptId]).toStrictEqual([0, "exact", receiptId]);
    expect(report.head.resolvedSha).toBe(rebased);
  });

  it("still carries once the push posted the very walkthrough comments the receipt reviewed", async () => {
    const receiptId = storeWalkthroughReceipt();
    live = { ...live, comments: [ON_THE_PR, POSTED_WALKTHROUGH] };
    const { exit, report } = await statusJson();
    expect([exit, report.verdict, report.carries, report.receipt!.receiptId]).toStrictEqual([
      0,
      "carried",
      true,
      receiptId,
    ]);
    expect(report.reasons).toStrictEqual([
      postedRoundCarriedNotice({ postedReviewId: "PRR_9", receiptId: "receipt-walkthrough" }),
    ]);
    expect(comparisons({ report })).toStrictEqual({ ...ALL_MATCH, comments: "differs", existingComments: "differs" });
    const admitted = unwrap(requireCleanDescriptionReview({ description: liveDescription(), home: world.home }));
    expect([admitted.kind, admitted.receipt.receiptId]).toStrictEqual(["carried", receiptId]);
  });

  it("asks GitHub once and writes nothing to the home", async () => {
    storeReceipt({ verdict: "CLEAN" });
    const before = homeFiles();
    expect(before.length).toBeGreaterThan(0);
    await statusJson();
    expect(reads).toStrictEqual([7]);
    expect(homeFiles()).toStrictEqual(before);
  });
});

describe("github pr review-status — a receipt that no longer carries", () => {
  it("names the nearest receipt and the body that moved when the live body was edited, exits 3, agrees with the gate", async () => {
    const receiptId = storeReceipt({ verdict: "CLEAN" });
    live = { ...live, body: `${LIVE_BODY}\nA line a human added on github.com.\n` };
    const { exit, report } = await statusJson();
    expect([exit, report.verdict, report.carries]).toStrictEqual([3, "missing", false]);
    expect([report.receipt!.role, report.receipt!.receiptId]).toStrictEqual(["nearest", receiptId]);
    expect(comparisons({ report })).toStrictEqual({ ...ALL_MATCH, body: "differs" });
    const refused = requireCleanDescriptionReview({ description: liveDescription(), home: world.home });
    expect(unwrapErr(refused).code).toBe("REVIEW_MISSING");
  });

  it("does not carry a posted walkthrough when another live comment arrived beside it, naming that comment", async () => {
    storeWalkthroughReceipt();
    const question = { ...ON_THE_PR, body: "And a third board?", id: "IC_2", url: `${ON_THE_PR.url}2` };
    live = { ...live, comments: [ON_THE_PR, POSTED_WALKTHROUGH, question] };
    const { exit, report } = await statusJson();
    expect([exit, report.verdict, report.carries]).toStrictEqual([3, "missing", false]);
    expect(report.reasons).toContain("live issue-comment IC_2 was added since the review");
    const refused = unwrapErr(requireCleanDescriptionReview({ description: liveDescription(), home: world.home }));
    expect(refused.code).toBe("REVIEW_MISSING");
  });

  it("does not carry a walkthrough posted with a body other than the one reviewed", async () => {
    storeWalkthroughReceipt();
    live = { ...live, comments: [ON_THE_PR, { ...POSTED_WALKTHROUGH, body: `${WALKTHROUGH.body} Reworded.` }] };
    const { exit, report } = await statusJson();
    expect([exit, report.verdict]).toStrictEqual([3, "missing"]);
    expect(report.reasons).toContain(
      "the review read inline comments this write was to post, and no GitHub review submitted since reproduces them byte for byte",
    );
  });

  it("names the rules as moved after a written rule changed", async () => {
    storeReceipt({ verdict: "CLEAN" });
    const rules = world.described().installedRulesRoot;
    writeFileSync(join(rules, DESCRIPTION_RULE_FILES[0]!), "# a rule\n\nA rule the review never read.\n");
    const { exit, report } = await statusJson();
    expect([exit, report.verdict]).toStrictEqual([3, "missing"]);
    expect(comparisons({ report })).toStrictEqual({ ...ALL_MATCH, rules: "differs" });
  });

  it("exits 1 on a BROKEN review of these exact bytes, naming its summary, and agrees with the gate", async () => {
    const receiptId = storeReceipt({ verdict: "BROKEN" });
    const { exit, report } = await statusJson();
    expect([exit, report.verdict, report.carries, report.receipt!.receiptId]).toStrictEqual([
      1,
      "broken",
      false,
      receiptId,
    ]);
    expect(report.reasons).toStrictEqual(["The body claims a test that does not exist."]);
    const refused = requireCleanDescriptionReview({ description: liveDescription(), home: world.home });
    expect(unwrapErr(refused).code).toBe("REVIEW_BROKEN");
  });

  it("names no receipt and compares nothing when the store holds none, exiting 3", async () => {
    const { exit, report } = await statusJson();
    expect([exit, report.verdict, report.receipt]).toStrictEqual([3, "missing", null]);
    expect(report.fields.map((row) => [row.comparison, row.receiptValue])).toStrictEqual(
      Array.from({ length: 8 }, () => ["no-receipt", null]),
    );
  });
});

describe("github pr review-status — reads and arguments", () => {
  it("prints the headline, the receipt and one row per field as text", async () => {
    const receiptId = storeReceipt({ verdict: "CLEAN" });
    const exit = await runGithubPrReviewStatus({
      deps: deps(),
      rest: ["--repo", "acme/widgets", "--number", "7", "--home", world.home],
    });
    expect(exit).toBe(0);
    expect(printed[0]).toBe("acme/widgets#7 description review carries: a CLEAN review covers these exact bytes");
    expect(printed[1]).toBe(`  receipt (matched): ${receiptId} CLEAN, recorded 2026-11-17T01:00:00.000Z`);
    expect(printed.slice(2, 10).map((line) => line.trim().split(/\s+/).slice(0, 2))).toStrictEqual(
      ORDER.map((field) => [field, "match"]),
    );
  });

  it("exits 1 naming the failure when the pull request cannot be read", async () => {
    const failing: GithubPrReviewStatusDeps = {
      ...deps(),
      readLive: () => Promise.resolve(err(DescriptionReviewErrors.pullRequestReadFailed({ detail: "rate limited" }))),
    };
    const exit = await runGithubPrReviewStatus({
      deps: failing,
      rest: ["--repo", "acme/widgets", "--number", "7", "--home", world.home],
    });
    expect([exit, printed]).toStrictEqual([1, []]);
    expect(diagnostics).toStrictEqual([
      "the pull request could not be read for its description review status: rate limited",
    ]);
  });

  it("exits 1 on a screenshot with no upload receipt, naming the same problem the write's own check refuses on", async () => {
    live = { ...live, body: unwrap(renderPrBody({ form: EXAMPLE_PR_FORM })), title: EXAMPLE_PR_FORM.title };
    const writeRefuses = descriptionImagesOf({ form: EXAMPLE_PR_FORM, home: world.home }).problems;
    expect(writeRefuses.length).toBeGreaterThan(0);
    const exit = await runGithubPrReviewStatus({
      deps: deps(),
      rest: ["--repo", "acme/widgets", "--number", "7", "--home", world.home],
    });
    expect([exit, printed]).toStrictEqual([1, []]);
    expect(diagnostics).toStrictEqual(writeRefuses);
  });

  it("exits 2 without reading anything when --number is missing", async () => {
    const exit = await runGithubPrReviewStatus({ deps: deps(), rest: ["--repo", "acme/widgets"] });
    expect([exit, reads]).toStrictEqual([2, []]);
    expect(diagnostics[0]).toBe("--number is required as a positive integer; got nothing");
  });
});
