/**
 * The fleet-health note's memory over the store — the `hand-fleet-health-shown` row of `singleton_register`
 * (`../store/singletonRegister.ts`): what the last posted `fleet-unhealthy` card showed, or nothing
 * (`./fleetHealthShown.ts` says why the memory exists and when it moves).
 *
 * ## Read: the row, else the retired file once, else an empty row
 *
 * No row imports the retired `hand-steps/fleet-health-shown.json` ONCE through the same check the file's own read used
 * (`shownOf`). An absent file imports `{ shown: null }`, deliberately creating revision 1, so a memory an old build
 * writes LATER never becomes the authority. A file present but unreadable or malformed REFUSES the import with
 * `MONITOR_REGISTER_INVALID` naming it, rather than importing "no memory": the file's own read treated that as news
 * with a blind spot each pass, and an import is one-way, so adopting nothing would make the blind spot permanent and
 * silent. From then on the file is read by nothing.
 *
 * ## A change: one read, one compare-and-set, never retried
 *
 * A conflict is `MONITOR_REGISTER_CONFLICT`; an outage `MONITOR_REGISTER_UNAVAILABLE`, so the monitor reading is
 * refused — no "first ever note" is inferred from a store that could not answer. A replace that changes nothing writes
 * nothing, so a pass reading the fleet clear every tick never moves the row.
 */
import { isDeepStrictEqual } from "node:util";

import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import { changeImportedSingleton, readImportedSingleton } from "../store/importedSingleton.js";
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterErrorFactories,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../store/singletonRegister.js";
import { type MonitorError, MonitorErrors } from "./errors.js";
import { readFleetHealthShown, shownOf } from "./fleetHealthShown.js";
import type { FleetHealthShown } from "./types.js";

const REGISTER = "hand-fleet-health-shown";

/** The row's document: the last note's memory, or none. */
export interface FleetHealthShownDocument {
  readonly shown: FleetHealthShown | null;
}

/** The one door the monitor's fleet-health pass reads and writes its memory through. */
export interface FleetHealthShownPort {
  /** The last note's memory; undefined when none is remembered. */
  readonly read: (request: { readonly home: string }) => Promise<Result<FleetHealthShown | undefined, MonitorError>>;
  /** Remember what a posted card showed, or forget it (undefined) when the fleet read clear. */
  readonly replace: (request: {
    readonly home: string;
    readonly shown: FleetHealthShown | undefined;
  }) => Promise<Result<void, MonitorError>>;
}

/** The domain's two register failures, naming this register. */
const ERRORS: SingletonRegisterErrorFactories<MonitorError> = {
  revisionConflict: ({ expectedRevision }) =>
    MonitorErrors.monitorRegisterConflict({ expectedRevision, register: REGISTER }),
  storeUnavailable: ({ doing, reason }) =>
    MonitorErrors.monitorRegisterUnavailable({ doing, reason, register: REGISTER }),
};

/**
 * Decode the stored document whole.
 *
 * @param value the stored `jsonb`
 * @returns the document, or `MONITOR_REGISTER_INVALID`
 */
function decodeFleetHealthShownDocument({ value }: { value: unknown }): Result<FleetHealthShownDocument, MonitorError> {
  if (!isRecord(value) || !Object.hasOwn(value, "shown")) {
    return err(MonitorErrors.monitorRegisterInvalid({ register: REGISTER, why: "the document carries no `shown`" }));
  }
  if (value["shown"] === null) {
    return ok({ shown: null });
  }
  const shown = shownOf({ value: value["shown"] });
  if (shown === undefined) {
    return err(MonitorErrors.monitorRegisterInvalid({ register: REGISTER, why: "`shown` is not a remembered note" }));
  }
  return ok({ shown });
}

/**
 * The retired file as a document.
 *
 * @param home the Slopweaver home
 * @returns the document to import — `{ shown: null }` when the file is absent — or why the file will not import
 */
function readRetiredFleetHealthShown({ home }: { home: string }): Result<FleetHealthShownDocument, MonitorError> {
  const retired = readFleetHealthShown({ home });
  if (retired.problem !== undefined) {
    return err(MonitorErrors.monitorRegisterInvalid({ register: REGISTER, why: retired.problem }));
  }
  if (retired.shown === undefined) {
    return ok({ shown: null });
  }
  return ok({ shown: retired.shown });
}

/**
 * The register seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function fleetHealthShownDomainSeams(): Omit<
  SingletonRegisterSeams<FleetHealthShownDocument, MonitorError>,
  "connect"
> {
  return { decodeStored: decodeFleetHealthShownDocument, errors: ERRORS, readImport: readRetiredFleetHealthShown };
}

/**
 * The document a replace writes: the memory, or `null` for none — the row's spelling of "forgotten".
 *
 * @param shown what a posted card showed, or undefined when the fleet read clear
 * @returns the document
 */
function documentOf({ shown }: { shown: FleetHealthShown | undefined }): FleetHealthShownDocument {
  if (shown === undefined) {
    return { shown: null };
  }
  return { shown };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function fleetHealthShownPortOver({
  register,
}: {
  register: SingletonRegisterOperations<FleetHealthShownDocument, MonitorError>;
}): FleetHealthShownPort {
  return {
    read: async ({ home }) => {
      const read = await readImportedSingleton({ errors: ERRORS, home, register });
      if (read.isErr()) {
        return err(read.error);
      }
      const { shown } = read.value.document;
      if (shown === null) {
        return ok(undefined);
      }
      return ok(shown);
    },
    replace: ({ home, shown }) =>
      changeImportedSingleton({
        change: ({ document }) => {
          const next = documentOf({ shown });
          return { answer: undefined, next: isDeepStrictEqual(document, next) ? undefined : next };
        },
        errors: ERRORS,
        home,
        register,
      }),
  };
}

/**
 * The production port: the store the home selects. Constructed once by a composition root, never by library code.
 *
 * @returns the port the monitor's fleet-health pass is handed
 */
export function fleetHealthShownPort(): FleetHealthShownPort {
  return fleetHealthShownPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...fleetHealthShownDomainSeams(), id: REGISTER }),
    }),
  });
}
