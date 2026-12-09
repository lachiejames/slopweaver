/**
 * A failure-hold finding's board row, settled, written onto an explicit temp home's board with the full front-matter a
 * real finding carries — so a test of the failure hold reads the settlement exactly as the store's reader does.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { stateHomePaths } from "../../../../../stateHome.js";

/**
 * Put a board row for `slug` on the home's board, settled as given.
 *
 * @param home the explicit temp home whose board is written
 * @param slug the finding's slug, which is also its file name
 * @param settlement how the owner settled it
 */
export function writeSettledFinding({
  home,
  slug,
  settlement,
}: {
  home: string;
  slug: string;
  settlement: "answered" | "declined";
}): void {
  const dir = stateHomePaths({ home }).handovers;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${slug}.md`),
    [
      "---",
      `slug: ${slug}`,
      "kind: ask",
      'summary: "a recipe failed"',
      "status: ready",
      "askedIso: 2026-09-26T18:00:00.000Z",
      "origin: finding",
      "observedBy: recipe run-due",
      "evidence: [a log line]",
      "blockedBy: []",
      "artifact: null",
      "doneWhen: []",
      `settlement: ${settlement}`,
      "settlementWitness: '#1580'",
      'settlementReason: "their reason"',
      "---",
      "# finding",
      "",
    ].join("\n"),
  );
}
