/**
 * The owner's Later presses over the store — the `hand-later-presses` row of `singleton_register`
 * (`../store/singletonRegister.ts`): every open step the owner pressed Later on, and when.
 *
 * A `later` marker is consumed by the first reconcile that reads it and writes no register row (`./reconcile.ts`): Later
 * says nothing about whether the step happened. But a monitor that raises a lost notice's note again
 * (`../monitor/noticeReraise.ts`) has to tell "it went down by itself" from "the owner put it down", and by the time it
 * runs another reader has usually consumed the marker, so the reconcile records the press here first. A raise that
 * draws the step's note forgets it (`./note/raise.ts`).
 *
 * The retired `hand-steps/later/<id>` directory held one file per press, its body the instant,
 * and only the file's PRESENCE was ever read. The row keeps that: `{ entries: Record<stepId, pressedIso | null> }`,
 * where `null` is a press imported from a file whose instant would not read — it stands all the same, because what
 * holds a note down is that the press is on record, never its stamp.
 *
 * ## Read: the row, else the retired directory once, else an empty row
 *
 * An absent directory imports the empty document, deliberately creating revision 1, so a press an old build writes
 * LATER never becomes the authority. A directory that will not list refuses the import. From then on it is read by
 * nothing.
 *
 * ## A change: one read, one compare-and-set, never retried
 *
 * `reconcile` keeps the semantics the directory's writer had: a press on a step no longer open is the close a settle
 * leaves and is not recorded, and only a register that read whole prunes the entries of steps that left it. Unlike the
 * directory, it is all or nothing — one compare-and-set — so a failure leaves EVERY consumed marker for the caller to
 * keep. A reconcile that changes nothing writes nothing, so the console's poll never moves the row. An outage is
 * `HAND_STATE_STORE_UNAVAILABLE`, never "not pressed".
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../stateHome.js";
import { changeImportedSingleton, readImportedSingleton, type SingletonChange } from "../store/importedSingleton.js";
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterErrorFactories,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../store/singletonRegister.js";
import { type HandStepError, HandStepErrors } from "./errors.js";

const REGISTER = "hand-later-presses";

/** The row's document: each pressed step's id, and when it was pressed — null when an imported stamp would not read. */
export interface LaterPressDocument {
  readonly entries: Readonly<Record<string, string | null>>;
}

/** What one reconcile wrote: the presses it recorded and the entries it pruned. */
export interface LaterPressOutcome {
  readonly recorded: readonly string[];
  readonly pruned: readonly string[];
}

/** The one door every reader and writer of the owner's Later presses goes through. */
export interface LaterPressPort {
  /** Every step the owner pressed Later on and has not had raised since. */
  readonly read: (request: { readonly home: string }) => Promise<Result<ReadonlySet<string>, HandStepError>>;
  /** Whether a Later press stands on one step. */
  readonly stands: (request: { readonly home: string; readonly id: string }) => Promise<Result<boolean, HandStepError>>;
  /** Record each press on an open step and, when the register read whole, prune every entry whose step left it. */
  readonly reconcile: (request: {
    readonly home: string;
    readonly pressed: readonly string[];
    readonly open: ReadonlySet<string>;
    readonly prune: boolean;
    readonly nowIso: string;
  }) => Promise<Result<LaterPressOutcome, HandStepError>>;
  /** Drop one step's press, because its note was raised again; false, writing nothing, when none stood. */
  readonly forget: (request: { readonly home: string; readonly id: string }) => Promise<Result<boolean, HandStepError>>;
}

/** The domain's two register failures, naming this register. */
const ERRORS: SingletonRegisterErrorFactories<HandStepError> = {
  revisionConflict: ({ expectedRevision }) =>
    HandStepErrors.handStateRevisionConflict({ expectedRevision, register: REGISTER }),
  storeUnavailable: ({ doing, reason }) =>
    HandStepErrors.handStateStoreUnavailable({ doing, reason, register: REGISTER }),
};

/**
 * Decode the stored document whole.
 *
 * @param value the stored `jsonb`
 * @returns the document, or `HAND_STATE_INVALID`
 */
function decodeLaterPressDocument({ value }: { value: unknown }): Result<LaterPressDocument, HandStepError> {
  if (!isRecord(value) || !isRecord(value["entries"])) {
    return err(
      HandStepErrors.handStateInvalid({ register: REGISTER, why: "the document carries no `entries` object" }),
    );
  }
  const entries: [string, string | null][] = [];
  for (const [id, pressedIso] of Object.entries(value["entries"])) {
    if (pressedIso !== null && typeof pressedIso !== "string") {
      return err(
        HandStepErrors.handStateInvalid({
          register: REGISTER,
          why: `the press on "${id}" is neither an instant nor null`,
        }),
      );
    }
    entries.push([id, pressedIso]);
  }
  return ok({ entries: Object.fromEntries(entries) });
}

/**
 * What one reconcile writes, decided purely from the document it read.
 *
 * @param document the register as read
 * @param pressed the ids of the `later` markers the reconcile consumes
 * @param open every step id the register carries open
 * @param prune whether the register read with no skipped line
 * @param nowIso the stamp written for each press
 * @returns the document to write (undefined when nothing changed) and what changed
 */
export function laterReconcileOf({
  document,
  pressed,
  open,
  prune,
  nowIso,
}: {
  document: LaterPressDocument;
  pressed: readonly string[];
  open: ReadonlySet<string>;
  prune: boolean;
  nowIso: string;
}): SingletonChange<LaterPressDocument, LaterPressOutcome> {
  const recorded = [...new Set(pressed.filter((id) => open.has(id)))];
  const kept = Object.entries(document.entries).filter(([id]) => !prune || open.has(id));
  const pruned = Object.keys(document.entries).filter((id) => prune && !open.has(id));
  const unchanged = pruned.length === 0 && recorded.every((id) => document.entries[id] === nowIso);
  const answer = { pruned, recorded };
  if (unchanged) {
    return { answer, next: undefined };
  }
  const written = recorded.map((id): [string, string | null] => [id, nowIso]);
  return { answer, next: { entries: Object.fromEntries([...kept, ...written]) } };
}

/**
 * The retired directory as a document: every entry's name, with its body's instant when it reads as one.
 *
 * @param home the state home
 * @returns the document to import — empty when the directory is absent — or why the directory would not list
 */
function readRetiredLaterPresses({ home }: { home: string }): Result<LaterPressDocument, HandStepError> {
  const dir = stateHomePaths({ home }).handLaterPressesDir;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error: unknown) {
    if (isRecord(error) && error["code"] === "ENOENT") {
      return ok({ entries: {} });
    }
    return err(HandStepErrors.laterLedger({ cause: errorMessage({ error }), path: dir }));
  }
  const stamped = names.map((name): [string, string | null] => [name, retiredStamp({ path: join(dir, name) })]);
  return ok({ entries: Object.fromEntries(stamped) });
}

/**
 * One retired press's instant, or null when its body will not read as one — the press stands either way.
 *
 * @param path the press's file
 * @returns the instant, or null
 */
function retiredStamp({ path }: { path: string }): string | null {
  let body: string;
  try {
    body = readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
  if (Number.isNaN(Date.parse(body))) {
    return null;
  }
  return body;
}

/**
 * The register seams every port shares bar the connection: the retired directory's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function laterPressDomainSeams(): Omit<SingletonRegisterSeams<LaterPressDocument, HandStepError>, "connect"> {
  return { decodeStored: decodeLaterPressDocument, errors: ERRORS, readImport: readRetiredLaterPresses };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function laterPressPortOver({
  register,
}: {
  register: SingletonRegisterOperations<LaterPressDocument, HandStepError>;
}): LaterPressPort {
  const read = async ({ home }: { home: string }): Promise<Result<LaterPressDocument, HandStepError>> =>
    (await readImportedSingleton({ errors: ERRORS, home, register })).map(({ document }) => document);
  return {
    forget: ({ home, id }) =>
      changeImportedSingleton({
        change: ({ document }) => {
          if (!Object.hasOwn(document.entries, id)) {
            return { answer: false, next: undefined };
          }
          const entries = Object.fromEntries(Object.entries(document.entries).filter(([held]) => held !== id));
          return { answer: true, next: { entries } };
        },
        errors: ERRORS,
        home,
        register,
      }),
    read: async ({ home }) => (await read({ home })).map((document) => new Set(Object.keys(document.entries))),
    reconcile: ({ home, pressed, open, prune, nowIso }) =>
      changeImportedSingleton({
        change: ({ document }) => laterReconcileOf({ document, nowIso, open, pressed, prune }),
        errors: ERRORS,
        home,
        register,
      }),
    stands: async ({ home, id }) => (await read({ home })).map((document) => Object.hasOwn(document.entries, id)),
  };
}

/**
 * The production port: the store the home selects. Constructed once by a composition root, never by library code.
 *
 * @returns the port every reader and writer of a Later press is handed
 */
export function laterPressPort(): LaterPressPort {
  return laterPressPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...laterPressDomainSeams(), id: REGISTER }),
    }),
  });
}
