/**
 * `slopweaver store slack-asks` — which Slack asks the bot answered and which it stranded, read from the STORE.
 *
 * The ask-lifecycle log is the store's `slack-asks` ledger, the one the listener, `listen recover` and the dispatch
 * sweep append to, so this reads the same rows they do and never a file: after a wipe and a `store restore`, it is
 * what says which asks were left without an answer. A store that cannot be reached is the refusal, never an empty
 * ledger. The fold is `./slackAsksCore.ts`.
 */
import { safeJsonStringify } from "#lib/safeJson.js";
import { type AskLifecyclePort, slackAskLedgers } from "../../../live/ask/ports.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";

import { type AuthoredVerbDeps, productionAuthoredVerbDeps } from "./authoredDeps.js";
import { authoredHomeOf, refuseAuthoredUsage } from "./authoredShell.js";
import { SLACK_ASKS_USAGE } from "./authoredUsage.js";
import { storeTail } from "./core.js";
import { parseSlackAsksArgs, slackAskLine, slackAsksReport, slackAsksSummaryLines } from "./slackAsksCore.js";

/**
 * Run `store slack-asks` against injected seams.
 *
 * @param rest the argv after `store slack-asks`
 * @param asks the `slack-asks` ledger the asks are folded from
 * @param deps the home and the two output channels
 * @returns the process exit code
 */
export async function runStoreSlackAsks({
  rest,
  asks,
  deps,
}: {
  rest: readonly string[];
  asks: AskLifecyclePort;
  deps: Pick<AuthoredVerbDeps, "defaultHome" | "writeDiagnostic" | "writeOut">;
}): Promise<number> {
  const args = parseSlackAsksArgs({ rest });
  if (args.isErr()) {
    return refuseAuthoredUsage({ deps, problems: args.error, usage: SLACK_ASKS_USAGE, verb: "slack-asks" });
  }
  const text = await asks.readAll({ home: authoredHomeOf({ deps, named: args.value.home }) });
  if (text.isErr()) {
    deps.writeDiagnostic(`store slack-asks: ${text.error.message}`);
    return EXIT_ERROR;
  }
  const report = slackAsksReport({ text: text.value });
  const shown = report.asks.filter((ask) => !args.value.stranded || ask.stranded);
  if (args.value.json) {
    deps.writeOut(safeJsonStringify({ label: "store slack-asks --json", value: { ...report, asks: shown } }));
  } else {
    shown.forEach((row) => {
      deps.writeOut(slackAskLine({ row }));
    });
  }
  slackAsksSummaryLines({ report }).forEach((line) => {
    deps.writeDiagnostic(line);
  });
  return EXIT_OK;
}

/** `slopweaver store slack-asks`. */
export const storeSlackAsksCommand = defineCommand({
  run: (argv) =>
    runStoreSlackAsks({ asks: slackAskLedgers().asks, deps: productionAuthoredVerbDeps(), rest: storeTail({ argv }) }),
});
