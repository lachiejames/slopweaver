/**
 * `sweep board --write`'s publication: the shown findings and the pass's verdict census, written whole into the
 * home's cache directory (`<cache>/homes/<key>/hygiene/`). Split from `./boardRun.ts` so the verb's own flow and the
 * file edge it ends in each stay one readable thing.
 */
import { homeCachePaths } from "../../../homeCache.js";
import { writeHygieneDocument } from "../../../live/hygiene/reportStore.js";
import { renderSweepBoardCensusJson, sweepBoardCensus } from "../../../sweep/census.js";
import type { SweepCandidate } from "../../../sweep/classify.js";
import { EXIT_ERROR } from "../../exitCodes.js";
import { sweepBoardJsonLines } from "./boardEmit.js";

/**
 * Publish the shown candidates to `sweep-board.jsonl` in the home's cache directory (`<cache>/homes/<key>/hygiene/`), replacing the previous
 * document whole — after stdout was already written, so the terminal output is the same with or without it —
 * and the whole pass's verdict census beside it, as `sweep-board-census.json` (`../../../sweep/census.ts`).
 *
 * An empty selection writes a ZERO-BYTE document, which is the clean pass rather than an absence: a reader
 * tells "nothing to act on" from "never ran" by the file being there and fresh. A failed write is a failed
 * run — the previous document stands and the exit code says so, and so is a read `partialReadReasons`
 * found partial, which writes NEITHER document: a census counted over part of the board would read as the
 * whole board's unproven count.
 *
 * @param candidates every classified live row, which the census counts
 * @param writeDiagnostic the diagnostic channel; the confirmation goes to it so `--json` stays clean
 * @param exitCode what printing the selection answered
 * @param home the state home whose hygiene documents are replaced
 * @param partial why this read is not the whole board, empty when it is
 * @param scanned how many handover docs the scan read, carried on the census
 * @param shown the candidates the selection shows
 * @returns `exitCode` once both documents are written, else the error exit
 */
export function publishSweepBoard({
  candidates,
  exitCode,
  home,
  partial,
  scanned,
  shown,
  writeDiagnostic,
}: {
  candidates: readonly SweepCandidate[];
  exitCode: number;
  home: string;
  partial: readonly string[];
  scanned: number;
  shown: readonly SweepCandidate[];
  writeDiagnostic: (line: string) => void;
}): number {
  if (partial.length > 0) {
    partial.forEach((reason) => {
      writeDiagnostic(`sweep board: --write left the previous document standing because ${reason}`);
    });
    return EXIT_ERROR;
  }
  const cache = homeCachePaths({ home });
  if (cache.isErr()) {
    writeDiagnostic(`sweep board: ${cache.error.message}`);
    return EXIT_ERROR;
  }
  const paths = cache.value.hygiene;
  const findingLines = sweepBoardJsonLines({ candidates: shown });
  // The census FIRST: whatever tears between the two writes, the census describes the newest pass, and its
  // digest matches the findings beside it only when those are byte-for-byte what this pass wrote.
  const census = writeHygieneDocument({
    chunks: [`${renderSweepBoardCensusJson({ census: sweepBoardCensus({ candidates, findingLines, scanned }) })}\n`],
    path: paths.sweepBoardCensus,
  });
  const written = census.andThen(() =>
    writeHygieneDocument({
      chunks: findingLines.map((line) => `${line}\n`),
      path: paths.sweepBoard,
    }),
  );
  if (written.isErr()) {
    written.error.forEach((line) => {
      writeDiagnostic(`sweep board: ${line}`);
    });
    return EXIT_ERROR;
  }
  writeDiagnostic(`sweep board: wrote ${String(shown.length)} finding(s) to ${paths.sweepBoard}`);
  writeDiagnostic(`sweep board: wrote the census of ${String(candidates.length)} row(s) to ${paths.sweepBoardCensus}`);
  return exitCode;
}
