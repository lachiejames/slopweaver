/**
 * The Pull requests walk's seed: the committed synthetic landing reading with one row added for every act the verb
 * emits that the capture does not hold, recorded through the real `reading record` so the page draws every act's chip
 * rather than the four the capture happened to catch. Split from `./consoleWalkSeeds.ts`, whose verb runner it uses.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { safeJsonParse, safeJsonStringify } from "../../../lib/safeJson.js";
import { REPOSITORY_ROOT } from "./consoleSeed.js";
import { runVerb, type WalkSeedTarget } from "./consoleWalkSeeds.js";

/** The committed synthetic landing reading every worker home already holds (`./consoleSeed.ts`). */
const LANDING_FIXTURE = join(REPOSITORY_ROOT, "site", "fixtures", "landing-reading", "2026-09-20.json");

/** The landing document's parts this seed rewrites; `loose` keeps every other field as captured. */
const LandingEnvelope = z.object({
  document: z.looseObject({
    rows: z.array(z.looseObject({ action: z.string(), ready: z.boolean() })),
    tally: z.looseObject({}),
  }),
});

/** The two row fields the verb added after the fixture was captured, as `./consoleSeed.ts` patches them. */
const ROW_FIELDS_SINCE_CAPTURE = { authorLogin: "acme-owner", createdAtIso: "2026-09-19T00:00:00Z" } as const;

/** One landing row as the verb prints it: a bag of the fields this seed copies and patches. */
type WireRow = Readonly<Record<string, unknown>>;

/** The queue state of a row this machine pressed, its `headOid` set to the row's own when the row is built. */
const PRESSED_QUEUE = { kind: "pressed-not-queued", pressedAtIso: "2026-09-19T22:00:00Z" } as const;

/** The six landing tests in the verb's order, each passing, with one named test overridden to fail. */
function testsFailing({ id, why }: { id: string; why: string }): readonly WireRow[] {
  const passing: readonly WireRow[] = [
    { id: "undrafted", verdict: "pass", why: "it is not a draft" },
    { id: "ci-green", verdict: "pass", why: "10/10 passed, 0 failed, 0 pending" },
    { id: "mergeable", verdict: "pass", why: "it merges cleanly into main" },
    { id: "threads-clear", verdict: "pass", why: "no reviewer thread is waiting on us" },
    { id: "codeowners-satisfied", verdict: "pass", why: "GitHub holds no open code-owner request on it" },
    { id: "queue-available", verdict: "pass", why: "main has a merge queue" },
  ];
  return passing.map((test) => (test["id"] === id ? { id, verdict: "fail", why } : test));
}

/**
 * The fields one act's row carries beyond the fixture's green `press` row, each the value `github landing` sets
 * for that act (`src/review/landing.ts`'s ladder, `src/review/landingDispatch.ts`'s verdicts).
 */
const ACT_PATCHES: readonly { readonly action: string; readonly patch: WireRow }[] = [
  {
    action: "spawn-ci",
    patch: {
      actionDetail: "required check(s) failing: unit",
      ci: "red",
      ciFailure: { kind: "red", required: true },
      dispatch: {
        kind: "act",
        verdict: "rebase-and-fix",
        why: "required check(s) failing: unit — it is 1 commit(s) behind main",
      },
      failingChecks: [
        {
          name: "unit",
          required: true,
          state: "failure",
          url: "https://github.com/acme/slopweaver/actions/runs/1/job/1",
        },
      ],
      ready: false,
      tests: testsFailing({ id: "ci-green", why: "9/10 passed, 1 failed, 0 pending" }),
    },
  },
  {
    action: "spawn-coderabbit",
    patch: {
      actionDetail: "CodeRabbit asked for changes on two files",
      codeRabbit: "changes-requested",
      codeRabbitDetail: "CodeRabbit asked for changes on two files",
      dispatch: { kind: "act", verdict: "coderabbit-loop", why: "CodeRabbit asked for changes on two files" },
      ready: false,
    },
  },
  {
    action: "answer-threads",
    patch: {
      actionDetail: "acme-reviewer is waiting on us on 2 thread(s)",
      conversations: {
        codeRabbit: { answeredOpen: 0, awaitingUs: 0, open: 0, resolved: 0, reviewerLastWord: 0 },
        humans: { answeredOpen: 0, awaitingUs: 2, open: 2, resolved: 0, reviewerLastWord: 2 },
      },
      dispatch: {
        kind: "act",
        verdict: "resolve-then-merge",
        why: "acme-reviewer (2) is waiting on us, and nobody has been asked, so there is nothing to bump",
      },
      openThreads: [{ login: "acme-reviewer", open: 2 }],
      ready: false,
      tests: testsFailing({ id: "threads-clear", why: "acme-reviewer is waiting on us on 2 thread(s)" }),
    },
  },
  {
    action: "blocked-on",
    patch: {
      actionDetail: "GitHub holds a code-owner request open for @acme/platform",
      blockedOn: ["@acme/platform"],
      dispatch: {
        kind: "act",
        verdict: "draft-first-review-ask",
        why: "a code owner is still pending and nobody has been asked — draft the first review ask",
      },
      humanWait: {
        next: "name-the-reviewer",
        requestedAtIso: "2026-09-19T03:00:00Z",
        sentence: "@acme/platform holds it, and nobody has been asked yet",
        stale: "yes",
        who: ["@acme/platform"],
      },
      owedCodeowners: [["@acme/platform"]],
      ready: false,
      tests: testsFailing({
        id: "codeowners-satisfied",
        why: "GitHub holds an open code-owner request for @acme/platform",
      }),
    },
  },
  {
    action: "pressed-not-queued",
    patch: {
      actionDetail: "this machine pressed it and GitHub has no queue entry at that same head",
      dispatch: {
        kind: "waiting",
        why: "this machine pressed it and GitHub has no entry at that same head — do not press it again until the head moves",
      },
    },
  },
  {
    action: "queued",
    patch: {
      actionDetail: "already in the queue at position 1 (QUEUED)",
      dispatch: { kind: "waiting", why: "GitHub's merge queue has it — nothing to send anybody" },
      queue: { kind: "queued", position: 1, state: "QUEUED" },
    },
  },
  {
    action: "stacked",
    patch: {
      actionDetail: "its base is synthetic-walk-base, so the bottom of its stack lands first",
      baseRefName: "synthetic-walk-base",
      dispatch: { kind: "waiting", why: "its base is synthetic-walk-base — the bottom of its stack carries the act" },
      ready: false,
      stack: {
        baseRefName: "synthetic-walk-base",
        chain: [955, 1007],
        defaultBranch: "main",
        grounded: true,
        position: 2,
        size: 2,
        stacked: true,
      },
    },
  },
  {
    action: "no-queue",
    patch: {
      actionDetail: "release has no merge queue, so there is no button to press",
      baseRefName: "release",
      dispatch: {
        kind: "outside-the-set",
        why: "release has no merge queue, so there is no button to press and no dispatch verdict fits",
      },
      queue: { kind: "no-queue" },
      ready: false,
      tests: testsFailing({ id: "queue-available", why: "release has no merge queue" }),
    },
  },
  {
    action: "opted-out",
    patch: {
      actionDetail: "a label opts it out of any press: do-not-merge",
      dispatch: { kind: "waiting", why: "a label opts it out of any press: do-not-merge" },
      labels: ["do-not-merge"],
    },
  },
];

/** Every act `github landing` emits (`site/lib/prViews.ts`'s `PR_ACTION_ORDER`), which the seeded reading must hold. */
const LANDING_SEED_ACTS: readonly string[] = [
  "press",
  "spawn-ci",
  "spawn-coderabbit",
  "answer-threads",
  "blocked-on",
  "conflicting",
  "pressed-not-queued",
  "queued",
  "stacked",
  "no-queue",
  "opted-out",
  "unknown",
  "draft",
];

/**
 * The fixture's landing document with one row added for every act it does not already hold, each a copy of its green
 * `press` row carrying that act's own fields and a number, branch and head of its own, and the tally recounted.
 *
 * @param document the fixture's document
 * @returns the document to record
 */
function landingWithEveryAct({ document }: { document: z.infer<typeof LandingEnvelope>["document"] }): WireRow {
  const captured = document.rows.map((row) => ({ ...row, ...ROW_FIELDS_SINCE_CAPTURE }));
  const press = captured.find((row) => row.action === "press")!;
  const added = ACT_PATCHES.map(({ action, patch }, index): WireRow => {
    const number = 1000 + index;
    const headOid = String(number).padStart(40, "0");
    // A pressed-not-queued row names the head it was pressed at, which is this row's own.
    const pressedAt = action === "pressed-not-queued" ? { queue: { ...PRESSED_QUEUE, headOid } } : {};
    return {
      ...press,
      ...patch,
      ...pressedAt,
      action,
      headOid,
      headRefName: `synthetic-walk-${action}`,
      number,
      title: `Synthetic pull request ${String(number)}, ${action}`,
      url: `https://github.com/acme/slopweaver/pull/${String(number)}`,
    };
  });
  const rows = [...captured, ...added];
  const acts = [...new Set(rows.map((row) => String(row["action"])))];
  return {
    ...document,
    rows,
    tally: {
      ...document.tally,
      byAction: acts.map((action) => ({ action, count: rows.filter((row) => row["action"] === action).length })),
      ready: rows.filter((row) => row["ready"] === true).length,
      total: rows.length,
    },
  };
}

/** The part of `reading last --json` the seed reads back: the recorded document's rows. */
const RecordedLanding = z.object({
  document: z.object({ rows: z.array(z.looseObject({ action: z.string() })) }),
});

/**
 * Record a landing document through the real `reading record`, from a scratch file outside the home (as
 * `./consoleSeed.ts` keeps it: the home holds only what the verbs write), refusing on a non-zero exit.
 *
 * @param document the document to record
 * @param target the worker's home and the run's store
 */
function recordLanding({ document, target }: { document: WireRow; target: WalkSeedTarget }): void {
  const scratch = mkdtempSync(join(tmpdir(), "sw-walk-landing-"));
  try {
    const file = join(scratch, "landing-document.json");
    writeFileSync(file, `${safeJsonStringify({ label: "walk landing document", value: document })}\n`);
    const observedAt = new Date().toISOString();
    const recorded = runVerb({
      args: [
        "reading",
        "record",
        "--producer",
        "github landing",
        "--from",
        file,
        "--by",
        "console-walk-seed",
        "--observed-at",
        observedAt,
      ],
      target,
    });
    if (recorded.status !== 0) {
      throw new Error(`reading record exited ${String(recorded.status)}:\n${recorded.stdout}\n${recorded.stderr}`);
    }
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
}

/**
 * Seed the Pull requests page: the committed landing reading with one row added for each act it lacks, recorded as
 * newer than the worker's own, then read back through the `reading last` the page reads, refusing unless every act
 * the verb emits is on it.
 *
 * @param target the worker's home and the run's store
 */
export function seedPullRequestsWalk({ target }: { target: WalkSeedTarget }): void {
  const envelope = LandingEnvelope.parse(
    safeJsonParse({ label: LANDING_FIXTURE, text: readFileSync(LANDING_FIXTURE, "utf8") }),
  );
  recordLanding({ document: landingWithEveryAct({ document: envelope.document }), target });
  const last = runVerb({ args: ["reading", "last", "--producer", "github landing", "--json"], target });
  const read = RecordedLanding.parse(safeJsonParse({ label: "reading last --json", text: last.stdout }));
  const held = new Set(read.document.rows.map((row) => row.action));
  const missing = LANDING_SEED_ACTS.filter((act) => !held.has(act));
  if (missing.length > 0) {
    throw new Error(
      `the Pull requests seed set out to draw every act and reading last holds none of: ${missing.join(", ")}`,
    );
  }
}
