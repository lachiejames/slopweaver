import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { publishSweepBoard } from "../../../cli/commands/sweep/boardPublish.js";
import { EXIT_ERROR } from "../../../cli/exitCodes.js";
import { homeCachePaths } from "../../../homeCache.js";
import { unwrap } from "../../../lib/result.js";
import { renderSweepBoardCensusJson, sweepBoardCensus } from "../../../sweep/census.js";
import type { SweepCandidate } from "../../../sweep/classify.js";

const candidate = ({ slug, verdict }: Pick<SweepCandidate, "slug" | "verdict">): SweepCandidate => ({
  act: "none",
  path: `/h/handovers/${slug}.md`,
  slug,
  verdict,
  witness: "a witness",
});

const homes: string[] = [];

afterEach(() => {
  homes.splice(0).forEach((home) => {
    rmSync(home, { force: true, recursive: true });
  });
});

/** A fresh home, removed after the test. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "swb-"));
  homes.push(home);
  return home;
}

describe("publishSweepBoard", () => {
  it("writes the shown findings and the whole pass's census to the hygiene paths, and says so", () => {
    const home = freshHome();
    const shown = [candidate({ slug: "a", verdict: "SHIPPED" })];
    const candidates = [...shown, candidate({ slug: "b", verdict: "KEEP" })];
    const lines: string[] = [];
    const exit = publishSweepBoard({
      candidates,
      exitCode: 0,
      home,
      partial: [],
      scanned: 2,
      shown,
      writeDiagnostic: (line) => {
        lines.push(line);
      },
    });
    const paths = unwrap(homeCachePaths({ home })).hygiene;
    const findingLines = shown.map((row) => JSON.stringify(row));

    expect(exit).toBe(0);
    expect(readFileSync(paths.sweepBoard, "utf8")).toBe(`${findingLines.join("\n")}\n`);
    expect(readFileSync(paths.sweepBoardCensus, "utf8")).toBe(
      `${renderSweepBoardCensusJson({ census: sweepBoardCensus({ candidates, findingLines, scanned: 2 }) })}\n`,
    );
    expect(lines).toEqual([
      `sweep board: wrote 1 finding(s) to ${paths.sweepBoard}`,
      `sweep board: wrote the census of 2 row(s) to ${paths.sweepBoardCensus}`,
    ]);
    expect(existsSync(join(home, "live"))).toBe(false);
  });

  it("writes a zero-byte findings document for an empty selection", () => {
    const home = freshHome();
    publishSweepBoard({
      candidates: [],
      exitCode: 0,
      home,
      partial: [],
      scanned: 0,
      shown: [],
      writeDiagnostic: () => undefined,
    });
    expect(readFileSync(unwrap(homeCachePaths({ home })).hygiene.sweepBoard, "utf8")).toBe("");
  });

  it("writes neither document and fails when the read was partial", () => {
    const home = freshHome();
    const lines: string[] = [];
    const exit = publishSweepBoard({
      candidates: [],
      exitCode: 0,
      home,
      partial: ["one doc was unreadable"],
      scanned: 0,
      shown: [],
      writeDiagnostic: (line) => {
        lines.push(line);
      },
    });
    const paths = unwrap(homeCachePaths({ home })).hygiene;

    expect(exit).toBe(EXIT_ERROR);
    expect(lines).toEqual(["sweep board: --write left the previous document standing because one doc was unreadable"]);
    expect(existsSync(paths.sweepBoard)).toBe(false);
    expect(existsSync(paths.sweepBoardCensus)).toBe(false);
  });

  it("reports a failed write through the diagnostic channel and exits with the error code", () => {
    const home = freshHome();
    const paths = unwrap(homeCachePaths({ home })).hygiene;
    // A file where the hygiene directory should be, so no document can be created beneath it.
    mkdirSync(dirname(dirname(paths.sweepBoard)), { recursive: true });
    writeFileSync(dirname(paths.sweepBoard), "not a directory");
    const lines: string[] = [];
    const exit = publishSweepBoard({
      candidates: [],
      exitCode: 0,
      home,
      partial: [],
      scanned: 0,
      shown: [],
      writeDiagnostic: (line) => {
        lines.push(line);
      },
    });

    expect(exit).toBe(EXIT_ERROR);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((line) => line.startsWith("sweep board: "))).toBe(true);
    expect(lines.some((line) => line.includes(paths.sweepBoardCensus))).toBe(true);
  });
});
