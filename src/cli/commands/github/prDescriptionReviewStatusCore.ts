/**
 * Pure half of `slopweaver github pr review-status`: its arguments, the per-field comparison between the receipt the
 * gate decided on and the description as it stands, the report, its text, and the exit code.
 *
 * The question it answers is the one a session asks after a rebase or a rule change: does the description review
 * receipt still carry? The decision is the gate's own (`assessDescriptionReview`,
 * `../../../outbound/github/descriptionReviewGate.ts`), so this module only says it in a reader's words. The shell is
 * `./prDescriptionReviewStatusRun.ts`.
 */
import { err, ok, type Result } from "#lib/result.js";
import { stableStringify } from "#lib/stableStringify.js";

import { textSha256 } from "../../../outbound/github/descriptionReview.js";
import {
  type DescriptionReviewError,
  DescriptionReviewErrors,
} from "../../../outbound/github/descriptionReviewErrors.js";
import type {
  DescriptionManifestReading,
  DescriptionReviewCoverage,
} from "../../../outbound/github/descriptionReviewGate.js";
import type {
  DescriptionImage,
  DescriptionReviewManifest,
  DescriptionReviewReceipt,
  DescriptionRulesOrigin,
} from "../../../outbound/github/descriptionReviewTypes.js";
import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK } from "../../exitCodes.js";
import { type FlagSpec, parseFlags } from "../../parseFlags.js";

/** `review-status`'s value flags, named once so the spec and the advertised list cannot disagree. */
const STATUS_STRING_FLAGS: readonly string[] = ["repo", "number", "head", "cwd", "home"];
const STATUS_SPEC: FlagSpec = { boolean: ["json"], string: STATUS_STRING_FLAGS };

/** Every flag `review-status` accepts, for the help-truth ratchet. */
export const GITHUB_PR_REVIEW_STATUS_FLAG_NAMES: readonly string[] = [...STATUS_STRING_FLAGS, "json"].map(
  (name) => `--${name}`,
);

/** `review-status`'s resolved request. */
export interface GithubPrReviewStatusArgs {
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
  /** The commit to judge the change set at; undefined means the head GitHub reports. */
  readonly headRef: string | undefined;
  /** The checkout holding that commit and `origin/<base>`; undefined means the working directory. */
  readonly cwd: string | undefined;
  readonly json: boolean;
  readonly home: string | undefined;
}

/**
 * Parse `github pr review-status` before reading anything.
 *
 * @param rest argv after `github pr review-status`
 * @returns the request, or every usage problem
 */
export function parseGithubPrReviewStatusArgs({
  rest,
}: {
  rest: readonly string[];
}): Result<GithubPrReviewStatusArgs, DescriptionReviewError> {
  const parsed = parseFlags({ args: rest, spec: STATUS_SPEC });
  if (parsed.isErr()) {
    return err(DescriptionReviewErrors.usage({ problems: parsed.error }));
  }
  const { values } = parsed.value;
  const text = ({ name }: { name: string }): string | undefined => {
    const value = values[name];
    return typeof value === "string" ? value : undefined;
  };
  const problems: string[] = [];
  const repository = text({ name: "repo" });
  const match = repository === undefined ? null : /^([^/\s]+)\/([^/\s]+)$/.exec(repository);
  if (match === null) {
    problems.push(`--repo is required as owner/name; got ${repository === undefined ? "nothing" : `"${repository}"`}`);
  }
  const numberText = text({ name: "number" });
  if (numberText === undefined || !/^[1-9][0-9]*$/.test(numberText)) {
    problems.push(
      `--number is required as a positive integer; got ${numberText === undefined ? "nothing" : `"${numberText}"`}`,
    );
  }
  if (match === null || numberText === undefined || problems.length > 0) {
    return err(DescriptionReviewErrors.usage({ problems }));
  }
  return ok({
    cwd: text({ name: "cwd" }),
    headRef: text({ name: "head" }),
    home: text({ name: "home" }),
    json: values["json"] === true,
    number: Number(numberText),
    owner: match[1]!,
    repo: match[2]!,
  });
}

/** The answer in one word: covered exactly, carried, refused by a BROKEN review, or covered by nothing. */
export type DescriptionReviewStatusVerdict = "exact" | "carried" | "broken" | "missing";

/** One bound part of the manifest, as the receipt holds it and as the description stands. */
export interface DescriptionReviewFieldComparison {
  readonly field: "repository" | "title" | "body" | "comments" | "existingComments" | "images" | "rules" | "changeSet";
  /** The receipt's value; null when no receipt is there to compare against. */
  readonly receiptValue: string | null;
  readonly liveValue: string;
  readonly comparison: "match" | "differs" | "no-receipt";
}

/** The images as one comparable value: how many, and the digest of their canonical list. */
function imagesValue({ images }: { images: readonly DescriptionImage[] }): string {
  return `${String(images.length)} image(s) sha256:${textSha256({ text: stableStringify({ value: images }) })}`;
}

/** Each bound part of a manifest as one string, in the order a reader scans them. */
function fieldValues({
  manifest,
}: {
  manifest: DescriptionReviewManifest;
}): readonly (readonly [DescriptionReviewFieldComparison["field"], string])[] {
  return [
    ["repository", `${manifest.repository} onto ${manifest.baseBranch}`],
    ["title", `sha256:${manifest.titleSha256}`],
    ["body", `sha256:${manifest.bodySha256}`],
    ["comments", `sha256:${manifest.commentsSha256}`],
    ["existingComments", `sha256:${manifest.existingCommentsSha256}`],
    ["images", imagesValue({ images: manifest.images })],
    ["rules", `sha256:${manifest.rulesSha256}`],
    ["changeSet", manifest.changeDigest],
  ];
}

/**
 * Compare every bound part of a receipt's manifest with the manifest the description would be written under now.
 *
 * @param receipt the receipt's manifest, or undefined when none is there to compare against
 * @param live the manifest a write of the description as it stands would send
 * @returns one row per bound part, in a fixed order
 */
export function descriptionReviewFieldComparisons({
  receipt,
  live,
}: {
  receipt: DescriptionReviewManifest | undefined;
  live: DescriptionReviewManifest;
}): readonly DescriptionReviewFieldComparison[] {
  const reviewed = receipt === undefined ? undefined : new Map(fieldValues({ manifest: receipt }));
  return fieldValues({ manifest: live }).map(([field, liveValue]) => {
    if (reviewed === undefined) {
      return { comparison: "no-receipt", field, liveValue, receiptValue: null };
    }
    const receiptValue = reviewed.get(field)!;
    return { comparison: receiptValue === liveValue ? "match" : "differs", field, liveValue, receiptValue };
  });
}

/** Everything `review-status` says, as one value: the `--json` document and the text's source alike. */
export interface DescriptionReviewStatusReport {
  readonly repository: string;
  readonly number: number;
  readonly verdict: DescriptionReviewStatusVerdict;
  /** Whether a write of the description as it stands, posting no comments, would be opened by a CLEAN review. */
  readonly carries: boolean;
  /** The receipt the gate decided on, or the nearest when none covers the description; null when there is none. */
  readonly receipt: {
    readonly role: "matched" | "nearest";
    readonly receiptId: string;
    readonly verdict: "CLEAN" | "BROKEN";
    readonly recordedAtIso: string;
    readonly manifestSha256: string;
  } | null;
  /**
   * The digest of the evidence-free manifest a write would send. A receipt bound to cited evidence is stored under a
   * different digest even when it covers that write exactly, because the write cannot see the evidence.
   */
  readonly liveManifestSha256: string;
  /** Every part a write binds; the cited evidence a receipt may also bind has no live value to compare. */
  readonly fields: readonly DescriptionReviewFieldComparison[];
  /**
   * The carried notice, a BROKEN summary, reactivated threads, or why nothing carried, with a `skipped <path>` line per
   * retired receipt file a carry's store read passed over; empty for an exact match.
   */
  readonly reasons: readonly string[];
  readonly head: { readonly requested: string; readonly resolvedSha: string; readonly githubSha: string };
  readonly base: { readonly branch: string; readonly ref: string; readonly mergeBaseSha: string };
  readonly rulesOrigin: DescriptionRulesOrigin;
  /** Always 0: the status judges a write posting no inline comments, which a self-review round is not. */
  readonly outgoingComments: 0;
}

/** The public verdict, the receipt behind it, and the lines that explain it. */
function judged({ coverage }: { coverage: DescriptionReviewCoverage }): {
  readonly verdict: DescriptionReviewStatusVerdict;
  readonly receipt: DescriptionReviewReceipt | undefined;
  readonly role: "matched" | "nearest";
  readonly reasons: readonly string[];
} {
  switch (coverage.kind) {
    case "exact": {
      return { reasons: [], receipt: coverage.receipt, role: "matched", verdict: "exact" };
    }
    case "carried": {
      const reasons = [coverage.notice, ...coverage.skippedReceipts];
      return { reasons, receipt: coverage.receipt, role: "matched", verdict: "carried" };
    }
    case "broken": {
      return { reasons: [coverage.receipt.summary], receipt: coverage.receipt, role: "matched", verdict: "broken" };
    }
    case "history-reactivated": {
      // Every row may read `match` here, so the reason is what explains a missing verdict over a matching receipt.
      const reasons = [
        ...coverage.skippedReceipts,
        `receipt ${coverage.receipt.receiptId} read these threads as history and they are live again: ${coverage.threadIds.join(", ")}`,
      ];
      return { reasons, receipt: coverage.receipt, role: "matched", verdict: "missing" };
    }
    case "missing": {
      const reasons = [...coverage.skippedReceipts, ...coverage.differences];
      return { reasons, receipt: coverage.nearest, role: "nearest", verdict: "missing" };
    }
    default: {
      const unhandled: never = coverage;
      return unhandled;
    }
  }
}

/**
 * The report over one assessment.
 *
 * @param coverage what the gate decided
 * @param reading the manifest and readings that decision was made over
 * @param requestedHead the ref the change set was asked for at (`--head`, else GitHub's head sha)
 * @param githubHeadSha the head GitHub reported in the same read as the description
 * @returns the report
 */
export function descriptionReviewStatusReport({
  coverage,
  reading,
  repository,
  number,
  requestedHead,
  githubHeadSha,
}: {
  coverage: DescriptionReviewCoverage;
  reading: DescriptionManifestReading;
  repository: string;
  number: number;
  requestedHead: string;
  githubHeadSha: string;
}): DescriptionReviewStatusReport {
  const { verdict, receipt, role, reasons } = judged({ coverage });
  return {
    base: {
      branch: reading.manifest.baseBranch,
      mergeBaseSha: reading.change.mergeBaseSha,
      ref: `origin/${reading.manifest.baseBranch}`,
    },
    carries: verdict === "exact" || verdict === "carried",
    fields: descriptionReviewFieldComparisons({ live: reading.manifest, receipt: receipt?.manifest }),
    head: { githubSha: githubHeadSha, requested: requestedHead, resolvedSha: reading.change.headSha },
    liveManifestSha256: reading.writeManifestSha256,
    number,
    outgoingComments: 0,
    reasons,
    receipt:
      receipt === undefined
        ? null
        : {
            manifestSha256: receipt.manifestSha256,
            receiptId: receipt.receiptId,
            recordedAtIso: receipt.recordedAtIso,
            role,
            verdict: receipt.verdict,
          },
    repository,
    rulesOrigin: reading.rulesOrigin,
    verdict,
  };
}

/** The leading characters of a long value, enough to tell two apart in a terminal. */
function short({ value }: { value: string | null }): string {
  if (value === null) {
    return "-";
  }
  return value.length > 24 ? `${value.slice(0, 24)}…` : value;
}

/** The headline sentence for each verdict. */
const HEADLINES: Readonly<Record<DescriptionReviewStatusVerdict, string>> = {
  broken: "does NOT carry: the review of these exact bytes is BROKEN",
  carried: "carries: an earlier CLEAN review is carried over a change that moved nothing it judged",
  exact: "carries: a CLEAN review covers these exact bytes",
  missing: "does NOT carry: no CLEAN review covers the description as it stands",
};

/**
 * The report as terminal lines.
 *
 * @returns the lines, headline first
 */
export function renderDescriptionReviewStatusText({
  report,
}: {
  report: DescriptionReviewStatusReport;
}): readonly string[] {
  const lines = [`${report.repository}#${String(report.number)} description review ${HEADLINES[report.verdict]}`];
  if (report.receipt === null) {
    lines.push("  receipt: none recorded for this repository and base");
  } else {
    const { role, receiptId, verdict, recordedAtIso } = report.receipt;
    lines.push(`  receipt (${role}): ${receiptId} ${verdict}, recorded ${recordedAtIso}`);
  }
  for (const row of report.fields) {
    const values = `receipt ${short({ value: row.receiptValue })}  live ${short({ value: row.liveValue })}`;
    lines.push(`  ${row.field.padEnd(17)}${row.comparison.padEnd(11)}${values}`);
  }
  const { head, base } = report;
  const headNote = head.resolvedSha === head.githubSha ? "GitHub's head" : `GitHub's head is ${head.githubSha}`;
  lines.push(`  head: ${head.requested} -> ${head.resolvedSha} (${headNote})`);
  lines.push(`  base: ${base.ref}, merge base ${base.mergeBaseSha}; fetch first if ${base.ref} may be stale`);
  const rules =
    report.rulesOrigin.kind === "head" ? `the head commit ${report.rulesOrigin.headSha}` : "the installed CLI";
  lines.push(`  rules read from ${rules}; judged as a write posting no inline comments`);
  for (const reason of report.reasons) {
    lines.push(`  - ${reason}`);
  }
  return lines;
}

/**
 * The exit code a report answers: 0 only when the receipt carries, so `review-status && <push>` is safe.
 *
 * @returns 0 for exact or carried, 1 for BROKEN (a refusal, as `review-record` exits on one), 3 for missing
 */
export function exitCodeForDescriptionReviewStatus({ verdict }: { verdict: DescriptionReviewStatusVerdict }): number {
  switch (verdict) {
    case "exact":
    case "carried": {
      return EXIT_OK;
    }
    case "broken": {
      return EXIT_ERROR;
    }
    case "missing": {
      return EXIT_EXPECTED_EMPTY;
    }
    default: {
      const unhandled: never = verdict;
      return unhandled;
    }
  }
}
