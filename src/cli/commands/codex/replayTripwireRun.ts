/**
 * `slopweaver codex replay-tripwire <artifact-id>` — replay ONE recorded pass through this checkout's off-track
 * tripwire and print what it says.
 *
 * It exists so a tripwire change carries a capture rather than only a test: run on two checkouts over the same
 * record, it shows the verdict each one's tripwire reaches. Read-only — one record read, lines printed, nothing
 * written, no network, no model. The decision is pure in `../../../codex/tripwireReplay.ts`; this is the shell.
 */

import { passArtifactRoot } from "../../../codex/artifactCache.js";
import { codexPassPort } from "../../../codex/passPort.js";
import { renderTripwireReplay, replayTripwire } from "../../../codex/tripwireReplay.js";
import { logger } from "../../../lib/logger.js";
import type { Result } from "../../../lib/result.js";
import { passEvidenceRoots } from "../../../stateHome.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { type FlagSpec, type ParsedFlags, parseFlags, stringFlagsOf } from "../../parseFlags.js";
import { CODEX_REPLAY_TRIPWIRE_USAGE } from "./replayTripwireUsage.js";

const VERB_ARG_OFFSET = 4;

/** The flags `codex replay-tripwire` accepts, beside its one positional artifact id. */
const REPLAY_TRIPWIRE_FLAGS: FlagSpec = { boolean: [], string: ["home"] };

/** The same flags, `--`-prefixed, for the help-truth ratchet. */
export const CODEX_REPLAY_TRIPWIRE_FLAG_NAMES: readonly string[] = [...stringFlagsOf({ spec: REPLAY_TRIPWIRE_FLAGS })]
  .map((name) => `--${name}`)
  .toSorted();

/**
 * Parse `codex replay-tripwire` arguments. Exported so the help-truth ratchet can probe the real parser.
 *
 * @param rest the verb's argument tail
 * @returns the parsed flags and positionals, or the errors
 */
export function parseCodexReplayTripwireArgs({ rest }: { rest: readonly string[] }): Result<ParsedFlags> {
  return parseFlags({ allowPositionals: true, args: rest, spec: REPLAY_TRIPWIRE_FLAGS });
}

/**
 * Print a usage refusal.
 *
 * @param problems what was wrong with the arguments
 * @returns `EXIT_USAGE`
 */
function refuseUsage({ problems }: { problems: readonly string[] }): number {
  for (const problem of problems) {
    logger.error({ msg: `codex replay-tripwire: ${problem}` });
  }
  logger.error({ msg: CODEX_REPLAY_TRIPWIRE_USAGE });
  return EXIT_USAGE;
}

/**
 * Run `codex replay-tripwire`.
 *
 * @param argv the full process argv
 * @returns `EXIT_OK` with the replay printed, `EXIT_USAGE` on bad arguments, `EXIT_ERROR` when the record cannot
 *   be read or replayed
 */
export async function runCodexReplayTripwire(argv: readonly string[]): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    logger.out({ line: CODEX_REPLAY_TRIPWIRE_USAGE });
    return EXIT_OK;
  }
  const parsed = parseCodexReplayTripwireArgs({ rest });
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
    logger.error({ msg: `codex replay-tripwire: ${artifactRoot.error.message}` });
    return EXIT_ERROR;
  }
  const read = await codexPassPort().read({ artifactId, home });
  if (read.isErr()) {
    logger.error({ msg: `codex replay-tripwire: ${read.error.message}` });
    return EXIT_ERROR;
  }
  const record = read.value;
  if (record === undefined) {
    logger.error({ msg: `codex replay-tripwire: no stored pass record for ${artifactId}` });
    return EXIT_ERROR;
  }
  const evidenceRoots = passEvidenceRoots({ artifactRoot: artifactRoot.value, home });
  const replay = replayTripwire({ evidenceRoots, record });
  if (replay.isErr()) {
    logger.error({ msg: `codex replay-tripwire: ${replay.error.message}` });
    return EXIT_ERROR;
  }
  for (const line of renderTripwireReplay({ replay: replay.value })) {
    logger.out({ line });
  }
  return EXIT_OK;
}

export const codexReplayTripwireCommand = defineCommand({ run: runCodexReplayTripwire });
