/**
 * `store import-fleet --only authored` — every file under the home's `authored` directories but the memory ones,
 * into `authored_body` and `authored_file` — and the runner it shares with `--only memory` (`./importMemoryLeg.ts`).
 *
 * Which directories those are is `../../../store/fleet/authoredDirectories.ts`, and which of them are memory is
 * `../../../store/fleet/authoredSelection.ts`: the two legs split the class between them, so a run of every leg
 * reads each authored file once. The table shape and why it is content-addressed is
 * `../../../store/schema/authored.ts`. Files are read one at a time and streamed into the store in bounded batches
 * (`../../../store/fleet/authoredStore.ts`), in one transaction, every insert `DO NOTHING` — so a second run over
 * an unchanged home writes zero rows. `authored_absent`, the stored paths the walk did not find, is
 * `./importAuthoredAbsence.ts`, rewritten for the leg's own selection only.
 *
 * A file that trips a secret class is REFUSED by name and never written. A binary body is scanned as raw bytes
 * and a git bundle's pack inflated and scanned too; both are counted in the leg's notes, because a secret inside
 * an image's compressed data is the one thing neither sees — the gap is printed rather than implied away.
 *
 * Before any of that, the retention step (`./importAuthoredRetention.ts`) takes OUT of the store what no longer
 * belongs in it: every version of a path the classification now keeps local-only, and every tool answer an earlier
 * import stored inside a call file. A call file's tool answers are stripped before it is hashed and stored, so the
 * store copy of `talk/calls/` is the call without what each tool returned.
 *
 * A listed file deleted before its read is not a refusal: it is named in a note and counts as absent on this run
 * (`./importAuthoredRead.ts`). A file still there that will not read stays a refusal.
 */
import { loadDenylistResult } from "../../../hygiene/scan.js";
import type { StoreClient } from "../../../store/client.js";
import { type ProjectedAuthoredFile, projectAuthoredFile } from "../../../store/fleet/authoredFile.js";
import { listAuthoredFiles } from "../../../store/fleet/authoredFiles.js";
import type { AuthoredSelection } from "../../../store/fleet/authoredSelection.js";
import { importAuthoredFiles } from "../../../store/fleet/authoredStore.js";
import { type FleetImportError, FleetImportErrors } from "../../../store/fleet/errors.js";
import { homeRelativePath } from "../../../store/fleet/homeWalk.js";

import { absenceNotes } from "./importAuthoredAbsence.js";
import { readListedFile, vanishedListedFileNotes } from "./importAuthoredRead.js";
import { runAuthoredRetention } from "./importAuthoredRetention.js";
import type { LegOutcome } from "./importFleetCore.js";

/** What the projection counted as it read. */
interface AuthoredTally {
  projected: number;
  binary: number;
  bundles: number;
  bytes: number;
  /** Home-relative paths the walk listed that were gone by the read. */
  vanished: string[];
}

/**
 * Every authored file, projected one at a time; a file that will not project is pushed onto `refused`, and one
 * deleted since the walk onto `tally.vanished` (`./importAuthoredRead.ts`).
 *
 * @param files the absolute paths the walk found
 * @param home the state home the paths are made relative to
 * @param denylist the private denylist's words
 * @param refused where each refusal is recorded
 * @param tally counted as files are yielded
 * @returns a generator of projected files, in walk order
 */
function* projectedFiles({
  files,
  home,
  denylist,
  refused,
  tally,
}: {
  files: readonly string[];
  home: string;
  denylist: readonly string[];
  refused: FleetImportError[];
  tally: AuthoredTally;
}): Generator<ProjectedAuthoredFile> {
  for (const path of files) {
    const relativePath = homeRelativePath({ home, path });
    const read = readListedFile({ path });
    if (read.kind === "vanished") {
      tally.vanished.push(relativePath);
      continue;
    }
    if (read.kind === "unreadable") {
      refused.push(FleetImportErrors.unstorableAuthoredFile({ path: relativePath, reason: read.reason }));
      continue;
    }
    const { bytes, fileModifiedAt } = read;
    const projected = projectAuthoredFile({ bytes, denylist, fileModifiedAt, relativePath });
    if (projected.isErr()) {
      refused.push(projected.error);
      continue;
    }
    tally.projected += 1;
    tally.bytes += bytes.length;
    if (projected.value.bundle) {
      tally.bundles += 1;
    }
    if (projected.value.binary) {
      tally.binary += 1;
    }
    yield projected.value;
  }
}

/**
 * Write the projected files, or on a dry run only drain them — which still reads, hashes and scans every file,
 * so a dry run's counts and refusals are the real ones.
 *
 * @param client the open connection, or `undefined` on a dry run
 * @param files the projection, drained exactly once either way
 * @param home names the leg in a write failure
 * @param refused where a write failure is recorded
 * @returns new bodies plus new locations, zero on a dry run or a failed write
 */
async function writeOrDrain({
  client,
  files,
  home,
  refused,
}: {
  client: StoreClient | undefined;
  files: Iterable<ProjectedAuthoredFile>;
  home: string;
  refused: FleetImportError[];
}): Promise<number> {
  if (client === undefined) {
    const drain = files[Symbol.iterator]();
    while (drain.next().done !== true) {
      continue;
    }
    return 0;
  }
  const counts = await importAuthoredFiles({ client, files });
  if (counts.isErr()) {
    refused.push(FleetImportErrors.legWriteFailed({ path: home, reason: counts.error.message }));
    return 0;
  }
  return counts.value.bodies + counts.value.locations;
}

/**
 * The lines naming every entry a `split` directory holds with no row of its own — read by nothing until
 * `../../../store/fleet/authoredDirectories.ts` classifies it, and said so on every run.
 *
 * @param unclassified the home-relative entries the walk found unclassified
 * @returns no line when there are none, else a count and the entries
 */
export function unclassifiedNotes({ unclassified }: { unclassified: readonly string[] }): readonly string[] {
  if (unclassified.length === 0) {
    return [];
  }
  return [
    `${String(unclassified.length)} unclassified entr(ies) under a split directory, not read until authoredDirectories.ts names them: ${unclassified.join(", ")}`,
  ];
}

/** An authored directory the walk could not read, as the refusal the leg reports. */
function unreadableDirectoryRefusal({
  unreadable,
}: {
  unreadable: { locator: string; why: string };
}): FleetImportError {
  return FleetImportErrors.unstorableAuthoredFile({
    path: unreadable.locator,
    reason: `the directory would not read: ${unreadable.why}`,
  });
}

/** The refusal for a hygiene denylist that exists and will not read, which stops the whole leg. */
function unreadableDenylistRefusal({ path, reason }: { path: string; reason: string }): FleetImportError {
  return FleetImportErrors.unstorableAuthoredFile({
    path,
    reason: `the hygiene denylist would not read (${reason}), so no body can be checked for a secret`,
  });
}

/**
 * Which of the two legs over the authored class is running. The `authored` leg walks everything but the memory
 * directories and runs retention; the `memory` leg (`./importMemoryLeg.ts`) runs its mirror and walks the memory
 * directories alone. The shape keeps a caller from pairing a leg with the other leg's selection.
 */
export type AuthoredSelectionRun =
  | { readonly leg: "authored" }
  | {
      readonly leg: "memory";
      /** Mirror Claude Code's auto-memory into the home before the walk, returning its note lines. */
      readonly mirror: (refused: FleetImportError[]) => readonly string[];
    };

/**
 * Project every authored file, everything but the memory directories, and unless this is a dry run write the rows.
 *
 * @param client the open connection, or `undefined` on a dry run
 * @param home the state home whose authored directories are read
 * @returns what this leg did — `written` is new bodies plus new locations, so a re-run over an unchanged home
 *   reports zero
 */
export async function runAuthoredLeg({
  client,
  home,
}: {
  client: StoreClient | undefined;
  home: string;
}): Promise<LegOutcome> {
  return runAuthoredSelectionLeg({ client, home, run: { leg: "authored" } });
}

/**
 * Project one selection of the authored class and, unless this is a dry run, write the rows and rewrite that
 * selection's share of `authored_absent`.
 *
 * @param client the open connection, or `undefined` on a dry run
 * @param home the state home whose authored directories are read
 * @param run which leg, and so which selection, retention and mirror
 * @returns what this leg did — `written` is new bodies plus new locations, so a re-run over an unchanged home
 *   reports zero
 */
export async function runAuthoredSelectionLeg({
  client,
  home,
  run,
}: {
  client: StoreClient | undefined;
  home: string;
  run: AuthoredSelectionRun;
}): Promise<LegOutcome> {
  const refused: FleetImportError[] = [];
  const tally: AuthoredTally = { binary: 0, bundles: 0, bytes: 0, projected: 0, vanished: [] };
  const base = { absentSource: undefined, leg: run.leg, unreadableLines: 0 };
  const selection: AuthoredSelection = run.leg === "memory" ? "memory" : "not-memory";
  // Retention only ever takes data OUT of the store — a local-only path's rows, or a call version rewritten as a
  // strict subset of bytes already stored and scanned — so it needs no denylist and no later refusal holds it back.
  // No local-only path and no call file is under a memory directory, so the memory leg has none to run.
  const retention =
    run.leg === "authored" ? await runAuthoredRetention({ client, home, refused }) : { notes: [], written: 0 };
  const denylist = loadDenylistResult({ home });
  if (denylist.kind === "unreadable") {
    // A denylist that exists and cannot be read would scan every body against nothing and store what it
    // should have refused, so the leg writes nothing at all rather than a half-checked set.
    refused.push(unreadableDenylistRefusal({ path: denylist.path, reason: denylist.reason }));
    return { ...base, notes: retention.notes, projected: 0, refused, written: retention.written };
  }
  const mirrored = run.leg === "memory" ? run.mirror(refused) : [];
  const listing = listAuthoredFiles({ home, selection });
  listing.unreadable.forEach((unreadable) => refused.push(unreadableDirectoryRefusal({ unreadable })));
  const files = projectedFiles({
    denylist: denylist.kind === "loaded" ? denylist.lines : [],
    files: listing.files,
    home,
    refused,
    tally,
  });
  const written = await writeOrDrain({ client, files, home, refused });
  // `tally.vanished` is whole only when the write drained every file. A write that failed mid-stream stopped the
  // reads and recorded LEG_WRITE_FAILED, and `absenceWithheldBecause` then writes no absence from a partial walk.
  const absence = await absenceNotes({ client, home, listing, refused, selection, vanished: tally.vanished });
  return {
    ...base,
    notes: [
      `${String(listing.directories.length)} ${run.leg} director(ies), ${String(tally.bytes)} byte(s) read`,
      `${String(tally.binary)} binary file(s) scanned as raw bytes, ${String(tally.bundles)} of them git bundles also scanned object by object — a secret inside an image's compressed data is not seen`,
      ...retention.notes,
      ...mirrored,
      ...unclassifiedNotes({ unclassified: listing.unclassified }),
      ...vanishedListedFileNotes({ paths: tally.vanished }),
      ...absence,
    ],
    projected: tally.projected,
    refused,
    written: retention.written + written,
  };
}
