/**
 * `turn freeze`'s WRITE half: build the redacted fixture from a staged record set, scan it for anything that
 * survived redaction, and write it — or refuse with every hit. `./freeze.ts` parses the flags, selects the ask's
 * lifecycle and stages its records; its header carries why a fixture is cut where it is.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { loadDenylist } from "../../../hygiene/scan.js";
import { logger } from "../../../lib/logger.js";
import {
  FIXTURE_HOME_DIR,
  FIXTURE_MANIFEST_FILE,
  type FixtureManifest,
  type SelectedEvents,
} from "../../../live/turn/freeze/fixture.js";
import { type FrozenFile, fixtureManifestFor, readStringFieldOfLine } from "../../../live/turn/freeze/manifest.js";
import type { AskFileKey } from "../../../live/turn/freeze/plan.js";
import { type FixtureIdMap, redactFixtureText } from "../../../live/turn/freeze/redact.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { collectFrozenFiles, scanFrozenFiles } from "./freezeCollect.js";

/**
 * How this freeze's window was described on the command line, for the summary line to name.
 *
 * @param notAfter the `--not-after` instant, when one was given
 * @param through the `--through` kind, when one was given
 * @returns the cut, in the words the caller used
 */
export function cutDescription({
  notAfter,
  through,
}: {
  notAfter: string | undefined;
  through: string | undefined;
}): string {
  const parts = [through, notAfter].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? "(no cut)" : parts.join(" and ");
}

/**
 * Read the record set, redact it, and describe it — everything a freeze does before it decides whether the
 * result may be written at all.
 *
 * Split from `./freeze.ts`'s `freezeAsk` so the WRITE decision reads as three lines (scan, refuse, write) rather than
 * being buried under the redaction that produced the thing being scanned.
 *
 * The FILENAMES carry the ask key too — `<channel>-<messageTs>.json` — so they are redacted through the same map, as
 * a final pass once every id in the set has been minted. Doing it there rather than per file is what makes a
 * fixture's paths agree with its contents: every store recomputes a path from the channel it just read, and a raw
 * filename beside a synthetic `channel` field would be a fixture nothing can open.
 *
 * @param denylist the private org-word list
 * @param home the live state home to read the record set from
 * @param identity the ask's channel and addressing timestamp, as they appear on disk
 * @param incident what went wrong, in the freezer's own words
 * @param ids the working id map, extended in place
 * @param notAfter the instant the record set's window closes at, or `undefined` to derive it from the log
 * @param recordSet the ask's turn records, staged out of the store in the retired layout
 * @param selected the ask's own lifecycle lines, already truncated by `--through` and `--not-after`
 * @param skipped the lines already owed to the manifest (a record the staging could not decode), appended to
 * @param slug the fixture's own name
 * @param through the last lifecycle kind kept, for the manifest to state
 * @returns the fixture's redacted files and its manifest, neither yet written
 */
function buildFixture({
  denylist,
  home,
  identity,
  incident,
  ids,
  notAfter,
  recordSet,
  regresses,
  selected,
  skipped,
  slug,
  through,
}: {
  denylist: readonly string[];
  home: string;
  identity: AskFileKey;
  incident: string;
  ids: FixtureIdMap;
  notAfter: string | undefined;
  recordSet: string;
  regresses: readonly string[];
  selected: SelectedEvents;
  skipped: string[];
  slug: string;
  through: string | undefined;
}): { readonly files: readonly FrozenFile[]; readonly manifest: FixtureManifest } {
  const lastKept = selected.kept[selected.kept.length - 1]!;
  const replayNowIso = replayClock({ lastKept, notAfter });
  const collected = collectFrozenFiles({
    askIdentity: identity,
    denylist,
    events: selected.kept,
    home,
    ids,
    notAfterIso: replayNowIso,
    recordSet,
    skipped,
    withheldKinds: selected.withheldKinds,
  });
  const files = collected.map((file) => ({
    contents: file.contents,
    relativePath: redactFixtureText({ denylist, home, ids, text: file.relativePath }),
  }));
  const manifest = fixtureManifestFor({
    denylist,
    files,
    home,
    ids,
    incident,
    lastKept,
    regresses,
    replayNowIso,
    selected,
    skipped,
    slug,
    through,
  });
  return { files, manifest };
}

/**
 * The instant a replay judges this fixture at, and the instant its record set is windowed by.
 *
 * Three sources, most authoritative first, each absent case named by an `if` rather than coalesced — a
 * `??` chain here would hide which of the three actually answered. `--not-after` WINS when it was given: it
 * is the stated moment the defect fired, and the last kept event's own instant is only ever a stand-in for
 * that. `core.ts`'s usage text says when the stand-in is wrong. The wall clock is the last resort, for a
 * log line that declares no `tsIso` at all.
 *
 * @param lastKept the last lifecycle line the freeze kept
 * @param notAfter the `--not-after` instant, when one was given
 * @returns the instant to freeze at
 */
export function replayClock({ lastKept, notAfter }: { lastKept: string; notAfter: string | undefined }): string {
  if (notAfter !== undefined) {
    return notAfter;
  }
  const declared = readStringFieldOfLine({ field: "tsIso", line: lastKept });
  if (declared !== undefined) {
    return declared;
  }
  return new Date().toISOString();
}

/**
 * Build the fixture, scan it, and write it — or refuse with every hit that survived redaction.
 *
 * @param home the live state home
 * @param identity the ask's channel and addressing timestamp
 * @param incident what went wrong, in the freezer's own words
 * @param notAfter the instant the record set's window closes at, or `undefined` to derive it from the log
 * @param out the directory to write the fixture into
 * @param recordSet the ask's turn records, staged out of the store
 * @param regresses the register classes the fixture holds down
 * @param selected the ask's own lifecycle lines, already truncated
 * @param skipped the lines already owed to the manifest
 * @param slug the fixture's own name
 * @param through the last lifecycle kind kept
 * @returns the process exit code
 */
export function writeScanned({
  home,
  identity,
  incident,
  notAfter,
  out,
  recordSet,
  regresses,
  selected,
  skipped,
  slug,
  through,
}: {
  home: string;
  identity: { channel: string; messageTs: string };
  incident: string;
  notAfter: string | undefined;
  out: string;
  recordSet: string;
  regresses: readonly string[];
  selected: SelectedEvents;
  skipped: string[];
  slug: string;
  through: string | undefined;
}): number {
  const denylist = loadDenylist({ home });
  const ids: FixtureIdMap = new Map();
  const fixture = { home, identity, incident, notAfter, recordSet, regresses, selected, skipped, slug, through };
  const built = buildFixture({ ...fixture, denylist, ids });
  const manifestFile: FrozenFile = {
    contents: `${JSON.stringify(built.manifest, null, 2)}\n`,
    relativePath: FIXTURE_MANIFEST_FILE,
  };
  const hits = scanFrozenFiles({ denylist, files: [...built.files, manifestFile] });
  if (hits.length > 0) {
    logger.error({ msg: `turn freeze: REFUSING — ${String(hits.length)} leak-class hit(s) survived redaction:` });
    for (const hit of hits) {
      logger.error({ msg: `  ${hit}` });
    }
    return EXIT_ERROR;
  }
  writeFixture({ files: built.files, manifestFile, out });
  logger.out({
    line:
      `froze ${identity.channel}/${identity.messageTs} → ${out} — ${String(built.files.length)} file(s), ` +
      `${String(ids.size)} synthetic id(s), ${String(built.manifest.reviewRounds)} review round(s), ` +
      `${String(selected.withheldKinds.length)} event(s) withheld after ` +
      `${cutDescription({ notAfter, through })}, replay clock ${built.manifest.replayNowIso}`,
  });
  return EXIT_OK;
}

/**
 * Write the whole fixture, replacing any prior generation of it.
 *
 * Replaced rather than merged: a re-freeze that left an orphan file behind would leave the manifest lying
 * about what the fixture holds, and the manifest is the only thing a replay reads before trusting it.
 *
 * @param files the frozen home files, fixture-relative
 * @param manifestFile the manifest, already rendered
 * @param out the fixture directory
 */
function writeFixture({
  files,
  manifestFile,
  out,
}: {
  files: readonly FrozenFile[];
  manifestFile: FrozenFile;
  out: string;
}): void {
  rmSync(out, { force: true, recursive: true });
  for (const file of files) {
    const target = join(out, FIXTURE_HOME_DIR, file.relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.contents, "utf8");
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, manifestFile.relativePath), manifestFile.contents, "utf8");
}
