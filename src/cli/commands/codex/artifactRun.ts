/**
 * `slopweaver codex artifact <artifact-id>` — write ONE stored pass's artifact back into the home cache and print
 * its path.
 *
 * The `codex_pass` row is the only copy of a pass; the file under `<home cache>/codex-artifacts/<id>/` is a
 * rendering a session reads. A pass whose cache write failed after the store kept it says so and names this verb,
 * and a cleared cache is refilled the same way. No network, no model.
 */

import { materializeCodexArtifact, passArtifactRoot } from "../../../codex/artifactCache.js";
import { codexPassPort } from "../../../codex/passPort.js";
import { logger } from "../../../lib/logger.js";
import type { Result } from "../../../lib/result.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { type FlagSpec, type ParsedFlags, parseFlags, stringFlagsOf } from "../../parseFlags.js";
import { CODEX_ARTIFACT_USAGE } from "./artifactUsage.js";

const VERB_ARG_OFFSET = 4;

/** The flags `codex artifact` accepts, beside its one positional artifact id. */
const ARTIFACT_FLAGS: FlagSpec = { boolean: [], string: ["home"] };

/** The same flags, `--`-prefixed, for the help-truth ratchet. */
export const CODEX_ARTIFACT_FLAG_NAMES: readonly string[] = [...stringFlagsOf({ spec: ARTIFACT_FLAGS })]
  .map((name) => `--${name}`)
  .toSorted();

/**
 * Parse `codex artifact` arguments. Exported so the help-truth ratchet can probe the real parser.
 *
 * @param rest the verb's argument tail
 * @returns the parsed flags and positionals, or the errors
 */
export function parseCodexArtifactArgs({ rest }: { rest: readonly string[] }): Result<ParsedFlags> {
  return parseFlags({ allowPositionals: true, args: rest, spec: ARTIFACT_FLAGS });
}

/**
 * Print a usage refusal.
 *
 * @param problems what was wrong with the arguments
 * @returns `EXIT_USAGE`
 */
function refuseUsage({ problems }: { problems: readonly string[] }): number {
  for (const problem of problems) {
    logger.error({ msg: `codex artifact: ${problem}` });
  }
  logger.error({ msg: CODEX_ARTIFACT_USAGE });
  return EXIT_USAGE;
}

/**
 * Run `codex artifact`.
 *
 * @param argv the full process argv
 * @returns `EXIT_OK` with the path printed, `EXIT_USAGE` on bad arguments, `EXIT_EXPECTED_EMPTY` when no stored
 *   pass carries an artifact under the id, `EXIT_ERROR` when the store or the cache cannot be reached
 */
export async function runCodexArtifact(argv: readonly string[]): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    logger.out({ line: CODEX_ARTIFACT_USAGE });
    return EXIT_OK;
  }
  const parsed = parseCodexArtifactArgs({ rest });
  if (parsed.isErr()) {
    return refuseUsage({ problems: parsed.error });
  }
  const [artifactId, ...extra] = parsed.value.positionals;
  if (artifactId === undefined || extra.length > 0) {
    return refuseUsage({ problems: ["exactly one <artifact-id> is required"] });
  }
  const homeFlag = parsed.value.values["home"];
  const home = resolveHome({ named: typeof homeFlag === "string" ? homeFlag : undefined });
  const artifactRoot = passArtifactRoot({ home });
  if (artifactRoot.isErr()) {
    logger.error({ msg: `codex artifact: ${artifactRoot.error.message}` });
    return EXIT_ERROR;
  }
  const read = await codexPassPort().readArtifact({ artifactId, home });
  if (read.isErr()) {
    logger.error({ msg: `codex artifact: ${read.error.message}` });
    return EXIT_ERROR;
  }
  const artifactText = read.value;
  if (artifactText === undefined) {
    logger.error({ msg: `codex artifact: no stored pass carries an artifact for ${artifactId}` });
    return EXIT_EXPECTED_EMPTY;
  }
  const written = materializeCodexArtifact({ artifactId, artifactRoot: artifactRoot.value, artifactText });
  if (written.isErr()) {
    logger.error({ msg: `codex artifact: ${written.error.message}` });
    return EXIT_ERROR;
  }
  logger.out({ line: written.value.artifactPath });
  return EXIT_OK;
}

export const codexArtifactCommand = defineCommand({ run: runCodexArtifact });
