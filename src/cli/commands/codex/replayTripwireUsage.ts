/** Usage for `codex replay-tripwire`, a leaf the manifest and the verb both import so `--help` and the parser share one string. */
export const CODEX_REPLAY_TRIPWIRE_USAGE =
  "usage: slopweaver codex replay-tripwire <artifact-id> [--home <dir>]\n" +
  "\n" +
  "Replay ONE recorded Codex pass through this checkout's off-track tripwire and print its verdict, the paths it\n" +
  "counts as sweeps outside the workspace and the repo, and its reasons. Read-only: it reads one pass record\n" +
  "under <home>/orchestration and writes nothing.\n" +
  "\n" +
  "A record does not say which command failed or when, so the early-window rule is judged from the judged\n" +
  "attempt's total elapsed time and failure count: the policy-retry attempt when there is one, else the initial.\n" +
  "A record with a wrap-up turn is refused, because its salvage folds in commands the live tripwire never\n" +
  "judged, and so is any attempt list other than [initial] or [initial, policy-retry] in that order. The output\n" +
  "states these limits on every run.\n" +
  "\n" +
  "  <artifact-id>  the pass's artifact id, as `codex status` and the pass's artifact print it";
