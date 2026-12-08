/**
 * The Alignment board projection over the store — the `alignment-board-projection` row of `singleton_register`
 * (`src/store/singletonRegister.ts`), read whole and replaced by compare-and-set.
 *
 * The projection is a CACHE of the board (`./alignmentBoardProjection.ts` says why it exists), so the row holds no
 * fact the docs and journals do not. What moving it into the store changes is only where the cache lives: the home
 * directory stops being written on every whole `handover list`.
 *
 * ## Read: the row, else the retired file once, else missing
 *
 * A row present is decoded whole; a row that will not decode is `ALIGNMENT_BOARD_INVALID` naming the row, never an
 * empty board. No row imports `$SLOPWEAVER_HOME/alignment-board.json` ONCE when it is there — a whole projection a
 * build before the move wrote, which saves the first read a cold rebuild and is served labelled `cache` like any
 * other — and from then on that file is read by nothing. No row and no file is `ALIGNMENT_BOARD_MISSING`.
 *
 * ## Replace: one read, one compare-and-set, never retried
 *
 * Both writers hand over a WHOLE board, so there is nothing to merge: a write pins to the revision it read and a
 * conflict means another whole board landed first, which stands. Retrying would let an older, slower scan
 * overwrite a newer one.
 *
 * ## A store outage is a refusal, never the file
 *
 * Every store failure is `ALIGNMENT_BOARD_STORE_UNAVAILABLE`. The callers' answer to it is the same as to a
 * missing row — rebuild from the board, or warn after printing it — and neither reads the retired file.
 *
 * Residue, stated: a row that will not decode cannot be replaced through the generic register, which decodes
 * before it exposes a revision, so `handover alignment-board` rebuilds live (and says why) on every read until the
 * row is repaired by hand. Nothing in this build writes such a row.
 */

import { errorMessage } from "#lib/errorMessage.js";
import { readStrictFileIfPresent } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import { stateHomePaths } from "../stateHome.js";
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../store/singletonRegister.js";
import { type AlignmentBoardProjection, decodeAlignmentBoardProjection } from "./alignmentBoardProjection.js";
import {
  ALIGNMENT_BOARD_STORE_SOURCE,
  type AlignmentBoardProjectionError,
  AlignmentBoardProjectionErrors,
} from "./alignmentBoardProjectionErrors.js";

/** The one door both writers and the one reader of the Alignment board projection go through. */
export interface AlignmentBoardProjectionPort {
  /** The projection whole, or why there is none to serve. */
  readonly read: (request: {
    readonly home: string;
  }) => Promise<Result<AlignmentBoardProjection, AlignmentBoardProjectionError>>;
  /** Replace the projection with a whole board: one read, one compare-and-set, never retried. */
  readonly replace: (request: {
    readonly home: string;
    readonly projection: AlignmentBoardProjection;
  }) => Promise<Result<AlignmentBoardProjection, AlignmentBoardProjectionError>>;
}

/** The register seams the port runs over. */
export type AlignmentBoardProjectionSeams = SingletonRegisterSeams<
  AlignmentBoardProjection,
  AlignmentBoardProjectionError
>;

/**
 * Read the retired `alignment-board.json` the one-time import consults.
 *
 * @param path the retired file, `stateHomePaths().alignmentBoardJson`
 * @returns the projection, `undefined` when no file is there, or why it would not read
 */
function readRetiredAlignmentBoardFile({
  path,
}: {
  path: string;
}): Result<AlignmentBoardProjection | undefined, AlignmentBoardProjectionError> {
  const read = readStrictFileIfPresent({ operation: "read the retired Alignment board projection", path });
  if (read.isErr()) {
    return err(AlignmentBoardProjectionErrors.unreadable({ detail: read.error.message, source: path }));
  }
  if (read.value === null) {
    return ok(undefined);
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label: "retired alignment board projection", text: read.value });
  } catch (cause) {
    return err(AlignmentBoardProjectionErrors.invalid({ detail: errorMessage({ error: cause }), source: path }));
  }
  return decodeAlignmentBoardProjection({ source: path, value });
}

/**
 * The register seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function alignmentBoardProjectionDomainSeams(): Omit<AlignmentBoardProjectionSeams, "connect"> {
  return {
    decodeStored: ({ value }) => decodeAlignmentBoardProjection({ source: ALIGNMENT_BOARD_STORE_SOURCE, value }),
    errors: {
      revisionConflict: AlignmentBoardProjectionErrors.revisionConflict,
      storeUnavailable: AlignmentBoardProjectionErrors.storeUnavailable,
    },
    readImport: ({ home }) => readRetiredAlignmentBoardFile({ path: stateHomePaths({ home }).alignmentBoardJson }),
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function alignmentBoardProjectionPortOver({
  register,
}: {
  register: SingletonRegisterOperations<AlignmentBoardProjection, AlignmentBoardProjectionError>;
}): AlignmentBoardProjectionPort {
  return {
    read: async ({ home }) => {
      const read = await register.read({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      if (read.value.document === undefined) {
        return err(AlignmentBoardProjectionErrors.missing());
      }
      return ok(read.value.document);
    },
    replace: async ({ home, projection }) => {
      const read = await register.read({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      const set = await register.compareAndSet({ document: projection, expectedRevision: read.value.revision, home });
      if (set.isErr()) {
        return err(set.error);
      }
      return ok(set.value.document);
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port `handover list` and `handover alignment-board` are handed
 */
export function alignmentBoardProjectionPort(): AlignmentBoardProjectionPort {
  return alignmentBoardProjectionPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({
        ...alignmentBoardProjectionDomainSeams(),
        id: "alignment-board-projection",
      }),
    }),
  });
}
