/** Usage for `codex artifact`, a leaf the manifest and the verb both import so `--help` and the parser share one string. */
export const CODEX_ARTIFACT_USAGE =
  "usage: slopweaver codex artifact <artifact-id> [--home <dir>]\n" +
  "\n" +
  "Write ONE stored Codex pass's artifact back into the home cache and print its path. The store holds every\n" +
  "pass; the file under the cache is a copy a session reads, so this is how a pass whose cache write failed,\n" +
  "or whose cache was cleared, is read again. Exits non-zero when no stored pass carries the id.\n" +
  "\n" +
  "  <artifact-id>  the pass's artifact id, as `codex status` and the pass's own report print it";
