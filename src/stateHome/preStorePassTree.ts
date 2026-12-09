/**
 * `$SLOPWEAVER_HOME/orchestration` — where a checkout before the store kept every Codex pass record, artifact and
 * review-attempt claim. Nothing writes it now: the `codex_pass` and `codex_review_attempt` rows are the authority,
 * and an artifact a session reads is a rendering under the home cache (`../codex/artifactCache.ts`).
 *
 * The path survives for exactly two READERS, and this module is the one place either finds it:
 *
 * - `store import-fleet --only codex`, which reads the tree's records into `codex_pass` byte for byte
 *   (`../store/fleet/codexPass.ts`);
 * - the tripwire's forbidden evidence ({@link passEvidenceRoots}): the tree still holds old verdicts until the
 *   owner archives it, and a pass reading another pass's verdict has lost its task wherever that verdict sits.
 *
 * `src/__tests__/unit/codex/noOrchestrationWriter.test.ts` holds the line: the literal path appears in no other
 * source file, and nothing creates or writes beneath it.
 */
import { join } from "node:path";

/**
 * The pre-store pass tree of one home. Pure: names a path, creates nothing.
 *
 * @param home the Slopweaver home
 * @returns `<home>/orchestration`
 */
export function preStorePassDir({ home }: { home: string }): string {
  return join(home, "orchestration");
}

/**
 * Every root a Codex pass must not read: the artifact cache this home renders passes into, and the pre-store tree an
 * earlier checkout wrote them under.
 *
 * @param home the Slopweaver home
 * @param artifactRoot `<home cache>/codex-artifacts`
 * @returns the roots the tripwire treats a read of as a pass prying into other passes' verdicts
 */
export function passEvidenceRoots({ artifactRoot, home }: { artifactRoot: string; home: string }): readonly string[] {
  return [artifactRoot, preStorePassDir({ home })];
}
