/**
 * `slopweaver session attribute --by worktree|row|plan` — where the window's Claude transcript draw and Codex passes
 * went, cut by worktree, by board row or by plan, so "does the spend turn into things the owner uses" can be re-read
 * without seating a session to measure it with one-off scripts.
 *
 * READ-ONLY. It reads the transcript corpus, the session ledger, the Codex pass ledger, the description-review
 * snapshots and receipts and — for `--by plan` only — the plan register through the read-only port and the names of
 * each Codex store's rollout files. It writes nothing, spends no model turn and reaches no network.
 *
 * The flags are `./attributeRequest.ts`, the reads `./attributeReads.ts` (on this machine, `./attributeDeps.ts`), the
 * joins `../../../sessions/attribution.ts`. A read that FAILED exits 1; a read that worked but could not see
 * everything still exits 0, with the report saying INCOMPLETE above every number, because the observed subtotal is
 * still the answer.
 */
import { safeJsonStringify } from "#lib/safeJson.js";

import { renderSessionAttribution } from "../../../sessions/attributionRender.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { productionSessionAttributeDeps } from "./attributeDeps.js";
import { measureAttribution, type SessionAttributeDeps } from "./attributeReads.js";
import { attributeRequestOf } from "./attributeRequest.js";
import { sessionUsage, VERB_ARG_OFFSET } from "./core.js";

/**
 * Run `session attribute` over injected reads.
 *
 * @param argv the full process argv
 * @param deps the reads and the output channel
 * @returns the exit code
 */
export async function runSessionAttributeWith({
  argv,
  deps,
}: {
  argv: readonly string[];
  deps: SessionAttributeDeps;
}): Promise<number> {
  const { log } = deps;
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    log.out({ line: sessionUsage({ verb: "attribute" }) });
    return EXIT_OK;
  }
  const request = attributeRequestOf({ nowIso: deps.nowIso(), rest });
  if (request.isErr()) {
    log.error({ msg: `session attribute: ${request.error.message}` });
    log.error({ msg: sessionUsage({ verb: "attribute" }) });
    return EXIT_USAGE;
  }
  const measured = await measureAttribution({ deps, request: request.value });
  if (measured.isErr()) {
    log.error({ msg: `session attribute: ${measured.error.message}` });
    return measured.error.code === "READ_FAILED" ? EXIT_ERROR : EXIT_USAGE;
  }
  const { report, coverage } = measured.value;
  if (request.value.json) {
    log.out({
      line: safeJsonStringify({
        label: "session attribute report",
        value: { complete: coverage.gaps.length === 0, coverage, report },
      }),
    });
    return EXIT_OK;
  }
  renderSessionAttribution({ coverage, limit: request.value.limit, report }).forEach((line) => {
    log.out({ line });
  });
  return EXIT_OK;
}

/**
 * Run `session attribute`.
 *
 * @param argv the full process argv
 * @returns the process exit code
 */
export async function runSessionAttribute(argv: readonly string[]): Promise<number> {
  return runSessionAttributeWith({ argv, deps: productionSessionAttributeDeps() });
}

export const sessionAttributeCommand = defineCommand({ run: runSessionAttribute });
