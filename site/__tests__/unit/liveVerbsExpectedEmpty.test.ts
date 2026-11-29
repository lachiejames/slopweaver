/**
 * Every live row whose verb answers "nothing yet" with exit 3 declares that exit, so the route hands the page the
 * answer in-band rather than a failed read the page draws as "could not be read". The `reading last` rows are found
 * by their argv, so a new one joins the rule without an edit here; the three that do not declare it yet are named,
 * each with why, so an omission is a decision a reader can see rather than a row nobody looked at.
 */
import { describe, expect, it } from "vitest";

import { NO_READING } from "../../components/live/reading";
import { NO_AVATARS } from "../../components/live/readPeople";
import { LIVE_VERBS } from "../../lib/liveVerbs";

/**
 * The `reading last` rows that do not declare `NO_READING` yet, and why. Each is outside the Fleet page this change
 * covers: its own page has an opening refresh or a panel that reads the failure as its "not yet" state today.
 */
const READING_LAST_EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  ["currency-reading", "the Queue's own opening refresh records it, and the Queue page is another seat's"],
  ["landing-reading", "the pull-request page's landing panel, outside the Fleet rows this change covers"],
]);

/** Rows that are not `reading last` but exit 3 for an empty answer, with the code each must declare. */
const DECLARED: ReadonlyMap<string, string> = new Map([
  ["avatars", NO_AVATARS],
  ["organisation", "ORG_NOT_CONFIGURED"],
  ["plan-usage", "NO_PLANS"],
  ["plans", "NO_PLANS"],
  ["workstreams", "NO_WORKSTREAMS"],
]);

/** Rows known to exit 3 that do not declare it yet, and why. */
const DECLARED_EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  ["reviewers", "exits 3 with no landing reading, and follows landing-reading's exception"],
]);

const isReadingLast = ({ argv }: { argv: readonly string[] }): boolean => argv[0] === "reading" && argv[1] === "last";

describe("LIVE_VERBS expected-empty declarations", () => {
  it("reads a registry with rows in it", () => {
    expect(LIVE_VERBS.length).toBeGreaterThan(0);
  });

  it("declares NO_READING on exit 3 for every reading-last row but the named exceptions", () => {
    const rows = LIVE_VERBS.filter(
      (row) => isReadingLast({ argv: row.argv }) && !READING_LAST_EXCEPTIONS.has(row.slug),
    );
    expect(rows.length).toBeGreaterThan(0);
    const wrong = rows
      .filter((row) => row.expectedEmpty?.code !== NO_READING || row.expectedEmpty.exitCode !== 3)
      .map((row) => row.slug);
    expect(wrong).toEqual([]);
  });

  it("covers the seven Fleet readings by name, so a renamed row cannot drop out of the filter unseen", () => {
    const fleet = [
      "burn-reading",
      "capacity-reading",
      "ceiling-reading",
      "listener-reading",
      "reconcile-reading",
      "wake-reading",
      "why-reading",
    ];
    const declared = LIVE_VERBS.filter(
      (row) => fleet.includes(row.slug) && isReadingLast({ argv: row.argv }) && row.expectedEmpty?.code === NO_READING,
    ).map((row) => row.slug);
    expect(declared.toSorted()).toEqual(fleet);
  });

  it("names every exception exactly once in the registry, so a deleted row cannot pass as an exception", () => {
    const named = [...READING_LAST_EXCEPTIONS.keys(), ...DECLARED.keys(), ...DECLARED_EXCEPTIONS.keys()];
    const counts = named.map((slug) => LIVE_VERBS.filter((row) => row.slug === slug).length);
    expect(counts).toEqual(named.map(() => 1));
  });

  it("keeps each reading-last exception undeclared, so one that gets fixed leaves this list", () => {
    const declared = LIVE_VERBS.filter(
      (row) => READING_LAST_EXCEPTIONS.has(row.slug) && row.expectedEmpty !== undefined,
    ).map((row) => row.slug);
    expect(declared).toEqual([]);
  });

  it("declares each non-reading row's own code on exit 3", () => {
    const seen = LIVE_VERBS.filter((row) => DECLARED.has(row.slug)).map((row) => [row.slug, row.expectedEmpty]);
    expect(Object.fromEntries(seen)).toEqual(
      Object.fromEntries([...DECLARED].map(([slug, code]) => [slug, { code, exitCode: 3 }])),
    );
  });
});
