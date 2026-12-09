/**
 * WHICH files one ask's freeze reads, and where each lands inside the fixture — the pure half of
 * `../../../cli/commands/turn/freeze.ts`.
 *
 * Two roots. The brief is a home file and is read from the live home. Every per-ask turn RECORD is a store row: the
 * freeze first stages the ask's rows into a scratch directory in the retired `live/slack/` layout (`./stage.ts`), and
 * every record path here is derived from that layout (`../turnRecordHomeImport.ts`'s `retiredTurnLayout`), never joined
 * by hand. So a fixture's layout is the retired home layout by construction, and a replay that materialises the
 * fixture as `$SLOPWEAVER_HOME` has the store import it through the same one-time import production uses.
 *
 * Pure: paths in, paths out. Nothing here touches the filesystem.
 */
import { relative } from "node:path";

import { WAVE_RECORD_FILE } from "../../../detective/waveHome.js";
import { stateHomePaths } from "../../../stateHome.js";
import { retiredTurnLayout } from "../turnRecordHomeImport.js";

/**
 * One file a freeze copies: where it is read from, and where it lands inside the fixture home.
 *
 * @internal
 */
export interface FreezeSource {
  /** The absolute path read — in the live home, or in the staged record set. */
  readonly from: string;
  /** The path inside the fixture's `home/` directory, always POSIX-relative. */
  readonly to: string;
  /** Whether an absent file is ordinary (most of these) or a freeze that cannot proceed. */
  readonly required: boolean;
}

/**
 * How a record-set file is KEYED — `<channel>-<messageTs>`, the same two fields every turn record and
 * `briefStore` key by. Narrower than `AskIdentity` on purpose: `threadTs` names where a reply lands and has never
 * been part of a key, so requiring it here would make a freeze demand a field it does not use.
 */
export interface AskFileKey {
  readonly channel: string;
  readonly messageTs: string;
}

/**
 * The record-set files one ask's freeze copies, in write order.
 *
 * The ask log is deliberately absent: it is never copied but rewritten, because the shared ledger holds every ask on
 * the machine and a fixture may carry exactly one.
 *
 * @param askIdentity the ask being frozen
 * @param home the live state home the brief is read from
 * @param recordSet the staged record set the turn records are read from
 * @returns every candidate source, required ones first
 */
export function freezeSources({
  askIdentity,
  home,
  recordSet,
}: {
  askIdentity: AskFileKey;
  home: string;
  recordSet: string;
}): readonly FreezeSource[] {
  const layout = retiredTurnLayout({ home: recordSet });
  const key = `${askIdentity.channel}-${askIdentity.messageTs}`;
  const brief = `${stateHomePaths({ home }).briefs}/${key}.json`;
  const reviewDir = `${layout.reviews}/${key}`;
  const staged = [
    `${layout.dispatches}/${key}.json`,
    `${layout.turnMarkers}/${key}.json`,
    `${reviewDir}/record.json`,
    `${reviewDir}/verdict.json`,
  ].map((path) => ({ from: path, required: false, to: relativeToHome({ home: recordSet, path }) }));
  return [{ from: brief, required: true, to: relativeToHome({ home, path: brief }) }, ...staged];
}

/**
 * The record-set files whose NAMES are only knowable by listing — every round of review a turn spent, every draft it
 * checkpointed, and every detective wave it planned.
 *
 * Split from {@link freezeSources} rather than folded into it because the two are different kinds of fact. That list
 * is fixed and derivable from the ask's key alone; this one depends on what the store holds, so the caller lists the
 * staged directories and this function stays pure over the names. Naming exactly the two review files a single round
 * leaves (`record.json`, `verdict.json`) would lose every later round: a turn that spent four rounds — measured on ask
 * `C0SYN000008/1789046247.801199` — would freeze as a turn that spent one. See `../checkpoint.ts`.
 *
 * `packet.md` is excluded, as the manifest's standing exclusions say: it is free prose composed for a human reviewer
 * and no replay assertion reads it. A detective wave contributes only its `wave.json` for the same reason — its briefs
 * and reports are prose quoting what the detectives read (`detective/waveHome.ts`).
 *
 * @param askIdentity the ask being frozen
 * @param checkpointEntries the entry names in the ask's staged checkpoint directory, or empty when it has none
 * @param detectiveWaves the staged wave directory names, or empty when it has none
 * @param recordSet the staged record set
 * @param reviewEntries the entry names in the ask's staged review directory, or empty when it has none
 * @returns every candidate source, none required
 */
export function freezeDirectorySources({
  askIdentity,
  checkpointEntries,
  detectiveWaves,
  recordSet,
  reviewEntries,
}: {
  askIdentity: AskFileKey;
  checkpointEntries: readonly string[];
  detectiveWaves: readonly string[];
  recordSet: string;
  reviewEntries: readonly string[];
}): readonly FreezeSource[] {
  const layout = retiredTurnLayout({ home: recordSet });
  const key = `${askIdentity.channel}-${askIdentity.messageTs}`;
  const reviewDir = `${layout.reviews}/${key}`;
  const checkpointDir = `${layout.checkpoints}/${key}`;
  const rounds = reviewEntries
    .filter((name) => name.startsWith("verdict-superseded-") || name.startsWith("answer-reviewed-"))
    .map((name) => `${reviewDir}/${name}`);
  const checkpoints = checkpointEntries.map((name) => `${checkpointDir}/${name}`);
  const waves = detectiveWaves.map((name) => `${layout.detectives}/${key}/${name}/${WAVE_RECORD_FILE}`);
  return [...rounds, ...checkpoints, ...waves]
    .toSorted((left, right) => left.localeCompare(right))
    .map((path) => ({ from: path, required: false, to: relativeToHome({ home: recordSet, path }) }));
}

/**
 * A root-relative, POSIX-separated path for a file inside a home (or a staged record set).
 *
 * @param home the root
 * @param path the absolute path inside it
 * @returns the fixture-relative path
 */
export function relativeToHome({ home, path }: { home: string; path: string }): string {
  return relative(home, path).split("\\").join("/");
}

/**
 * Whether an absolute path sits inside the state home — the test that decides whether a composed answer can ride
 * along in the fixture at all.
 *
 * A worker that wrote its answer to a bare relative filename, or to a path outside the home, leaves an answer that is
 * unrecoverable from anywhere but its own session (measured on a review record carrying `answerPath: "answer.json"`).
 * A freeze says so rather than inventing one.
 *
 * @param home the live state home
 * @param path the candidate path
 * @returns whether the path is inside the home
 */
export function insideHome({ home, path }: { home: string; path: string }): boolean {
  const rel = relative(home, path);
  return rel.length > 0 && !rel.startsWith("..") && !rel.startsWith("/");
}
