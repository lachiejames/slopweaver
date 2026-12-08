/**
 * The owner's protect list, as the two captured-turn legs (`./importCaptureLegs.ts`) honour it before they read a
 * source OUTSIDE the state home.
 *
 * ## The defect this exists for
 *
 * The `dictations` and `codex-messages` legs resolved their source and read it without consulting
 * `protected-paths.json`, because the `PreToolUse` guard only ever sees a tool call's own operands, never a path a
 * verb resolves for itself. MEASURED: `slopweaver store import-fleet --only dictations --dry-run` projected 1820
 * recordings out of a Superwhisper folder the owner had marked `no-access`; it wrote nothing only because 31 other
 * recordings refused and the leg is all or nothing.
 *
 * ## What it decides
 *
 * The source ROOT is judged as a search (refused at, under or above a `no-access` entry); each file a leg opens is
 * judged as a read under its asked and real spellings, so a file linked in from a protected tree is caught although
 * the root is not protected. A withheld source is a note, never a refusal, exactly as `store status` prints NOT
 * SCANNED; a protect list that cannot be read refuses the leg, failing closed. Judging and opening are separate
 * system calls, the residue `../../../store/protectedBronze.ts` states for bronze.
 */
import { resolve } from "node:path";

import type { Result } from "#lib/result.js";
import { protectionHitAny } from "../../../protectedPaths/decide.js";
import { type OwnerProtectionError, resolvedPathSpellings } from "../../../protectedPaths/ownerEntries.js";
import type { ProtectedPath } from "../../../protectedPaths/registry.js";
import { captureSourceWithheldBy, sourceWithheldNotes } from "../../../store/fleet/captureSources.js";
import { FleetImportErrors } from "../../../store/fleet/errors.js";

import { type LegOutcome, newTally, outcomeOf } from "./importFleetCore.js";
import type { FleetLeg } from "./importFleetUsage.js";

/**
 * The owner's protect-list entries, or why they could not be read — what `protectedPaths/ownerEntries.ts`'s
 * `ownerProtectionFor` answers. Its own error rather than the store's, whose message is about bronze.
 */
export type CaptureProtection = Result<readonly ProtectedPath[], OwnerProtectionError>;

/**
 * The outcome that stops a leg before it reads its source, or `undefined` when the protect list allows the read.
 *
 * @param leg which leg is about to read
 * @param source the source root, judged as a search of everything beneath it
 * @param files the paths the leg opens directly, each judged as a read under its real spelling
 * @param protection the owner's protect-list entries, or why they could not be read
 * @returns a `PROTECTION_UNKNOWN` refusal, the withheld notes and nothing else, or `undefined`
 */
export function protectedSourceOutcome({
  leg,
  source,
  files,
  protection,
}: {
  leg: FleetLeg;
  source: string;
  files: readonly string[];
  protection: CaptureProtection;
}): LegOutcome | undefined {
  if (protection.isErr()) {
    const tally = newTally();
    tally.refused.push(FleetImportErrors.captureProtectionUnknown({ path: source, reason: protection.error.reason }));
    return outcomeOf({ leg, tally });
  }
  const entries = protection.value;
  const hit = firstWithheld({ entries, files, source });
  if (hit === undefined) {
    return undefined;
  }
  return { ...outcomeOf({ leg, tally: newTally() }), notes: sourceWithheldNotes({ entry: hit, source }) };
}

/**
 * The first entry that withholds the root or one of its files, judged in that order and stopping at the first hit,
 * so a root already withheld never has a file under it resolved.
 *
 * @param source the source root, judged as a search
 * @param files the files the leg opens, each judged as a read
 * @param entries the owner's protect-list entries
 * @returns the entry, or `undefined` when everything may be read
 */
function firstWithheld({
  source,
  files,
  entries,
}: {
  source: string;
  files: readonly string[];
  entries: readonly ProtectedPath[];
}): ProtectedPath | undefined {
  const rootHit = judgedAskedFirst({
    judge: (spellings) => captureSourceWithheldBy({ entries, spellings }),
    path: source,
  });
  if (rootHit !== undefined) {
    return rootHit;
  }
  for (const file of files) {
    const fileHit = withheldFileBy({ entries, file });
    if (fileHit !== undefined) {
      return fileHit;
    }
  }
  return undefined;
}

/**
 * One path judged under its ASKED spelling first, and resolved to its real one only when that is clear — so a path
 * lexically under a `no-access` entry is refused before `realpathSync` touches anything there.
 *
 * @param path the path as the leg would use it
 * @param judge the protect-list judgement over a list of spellings
 * @param spellingsOf resolves the asked and real spellings, touching the filesystem; a test passes a recording fake
 * @returns the entry that refuses it, or `undefined`
 */
export function judgedAskedFirst({
  path,
  judge,
  spellingsOf = resolvedPathSpellings,
}: {
  path: string;
  judge: (spellings: readonly string[]) => ProtectedPath | undefined;
  spellingsOf?: (args: { path: string }) => readonly string[];
}): ProtectedPath | undefined {
  const asked = judge([resolve(path)]);
  if (asked !== undefined) {
    return asked;
  }
  return judge(spellingsOf({ path }));
}

/**
 * The `no-access` entry one file a leg is about to open reaches, under its asked spelling and then its real one.
 *
 * @param file the file about to be opened
 * @param entries the owner's protect-list entries
 * @returns the entry, or `undefined` when the file may be read
 */
export function withheldFileBy({
  file,
  entries,
}: {
  file: string;
  entries: readonly ProtectedPath[];
}): ProtectedPath | undefined {
  return judgedAskedFirst({
    judge: (targets) => protectionHitAny({ access: "read", entries, targets }),
    path: file,
  });
}

/**
 * The note for recordings linked in from a protected tree, said only when there were any.
 *
 * @param withheld how many recordings the protect list withheld
 * @returns zero or one note
 */
export function withheldRecordingsNote({ withheld }: { withheld: number }): readonly string[] {
  if (withheld === 0) {
    return [];
  }
  return [`${String(withheld)} recording(s) linked in from a path the owner's protect list marks no-access, not read`];
}
