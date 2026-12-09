/**
 * `slopweaver events tail`'s usage line, and nothing else.
 *
 * A LEAF on purpose: `cli/manifests/events.ts` reads these strings on EVERY invocation, because `--help`, `catalog` and
 * `discoverCommands` enumerate the manifest barrel whether or not one of these verbs runs. Kept in a command module, a
 * string would put that module and everything it imports on every invocation's load path. The command modules import
 * these from here, never the reverse. Import only other leaves: `src/__tests__/unit/cli/manifestBarrelClosure.test.ts`
 * fails on anything else.
 */

/** `slopweaver events tail`'s usage line. */
export const EVENTS_TAIL_USAGE =
  "usage: slopweaver events tail [--cursor <name>] [--since <seq>] [--source <s>] [--kind <a,b>]\n" +
  "                             [--min-severity info|warn|alert] [--limit <n>] [--follow] [--deadline-ms <n>]\n" +
  "                             [--home <dir>] [--json]\n" +
  "  Read the supervisor stream (the store's `supervisor-events` ledger) — every state change the Slack\n" +
  "  listener, the recipe scheduler, the merge hold and `github attach`/`github merge` publish.\n" +
  "  Exits 3 when it printed an `alert` event or detected a gap (a position past the stream's end: the store\n" +
  "  was reset under the reader); 0 when the stream was quiet. Exits 1 when the store cannot be reached.\n" +
  "  --cursor <name>       resume from this named cursor (a store row) and advance it to what this run\n" +
  "                        consumed. Lowercase letters, digits and hyphens; each name is its own position.\n" +
  "  --since <seq>         start after this stream seq instead of the cursor's. The cursor still advances.\n" +
  "  --source <s>          one of the sources in docs/supervisor-events.md — `listener`,\n" +
  "                        `recipe-scheduler`, `github-attach`, `github-merge` or `github-hold`.\n" +
  "  --kind <a,b>          only these event kinds, comma-separated.\n" +
  "  --min-severity <s>    only events at or above this severity (default: info).\n" +
  "  --limit <n>           print at most n events. The cursor advances only past what was CONSUMED, so the\n" +
  "                        next run resumes at the first event this one did not reach.\n" +
  "  --follow              keep reading as the stream grows, until interrupted or --deadline-ms elapses.\n" +
  "  --deadline-ms <n>     bound a --follow run. Without it, --follow runs until interrupted.";
