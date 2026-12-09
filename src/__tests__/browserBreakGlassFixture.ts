/**
 * An in-memory `browser_break_glass_grant` store: the seams `storeBrowserBreakGlassPort` runs over, kept as plain
 * arrays so a unit test drives every branch of the port — the one-time import, the marker, the record and every
 * refusal — with no database and no mock. A seam, not a mock: the fake keeps the invariants the Postgres half keeps
 * (`seq` is assigned in insert order, the marker is claimed once and only its winner inserts, a placeholder carries
 * no grant), and what only a real database can prove is `integration/browserBreakGlassStore.test.ts`.
 *
 * Every field of {@link BrowserBreakGlassFakeState} is mutable on purpose: a test changes the retired journal between
 * two calls, plants a corrupt row, empties the table under the marker, or switches the connection to an outage.
 */
import { unsetFieldAsNull } from "#lib/absent.js";
import { err, ok, type Result } from "#lib/result.js";

import type { BrowserBreakGlassGrant } from "../browser/breakGlass.js";
import { type BrowserBreakGlassError, BrowserBreakGlassErrors } from "../browser/breakGlassErrors.js";
import {
  type BrowserBreakGlassImportEntry,
  type BrowserBreakGlassPort,
  type BrowserBreakGlassRows,
  type BrowserBreakGlassSeams,
  type StoredBrowserBreakGlassRow,
  storeBrowserBreakGlassPort,
} from "../browser/breakGlassPort.js";
import type { ImportSource } from "../store/registerImport.js";

/**
 * One fake row: what the table holds, its import line included.
 *
 * @internal — named only through {@link BrowserBreakGlassFakeState}'s `rows`, which is how a test reaches it.
 */
export interface FakeBrowserBreakGlassRow extends StoredBrowserBreakGlassRow {
  readonly importLine: number | null;
}

/**
 * The fake's whole state — every field a test may read or move.
 *
 * @internal — named only through {@link BrowserBreakGlassFake}'s `state`, which is how a test reaches it.
 */
export interface BrowserBreakGlassFakeState {
  rows: FakeBrowserBreakGlassRow[];
  /** The import marker's claimed record count, or undefined when no import has run. */
  marker: number | undefined;
  /** What the retired journal read answers. */
  legacy: Result<ImportSource<BrowserBreakGlassImportEntry>, BrowserBreakGlassError>;
  connection: "open" | "unavailable";
  /** When set, the session read fails with this driver reason. */
  readFailure: string | undefined;
  /** When set, the record fails with this driver reason, writing nothing. */
  recordFailure: string | undefined;
  /** When set, closing a connection throws with this reason — after whatever the operation committed. */
  closeFailure: string | undefined;
  legacyReads: number;
  closes: number;
}

/** A fake store and the port over it. */
export interface BrowserBreakGlassFake {
  readonly state: BrowserBreakGlassFakeState;
  readonly port: BrowserBreakGlassPort;
}

/**
 * One grant as the table stores it.
 *
 * @param grant the grant, or null for a placeholder
 * @param sequence its `seq`
 * @param importLine the legacy line it came from, or null on a live record
 * @returns the stored row
 */
function storedOf({
  grant,
  sequence,
  importLine,
}: {
  grant: BrowserBreakGlassGrant | null;
  sequence: number;
  importLine: number | null;
}): FakeBrowserBreakGlassRow {
  if (grant === null) {
    return {
      expiresAtIso: null,
      importLine,
      issuedAtIso: null,
      page: null,
      reason: null,
      sequence,
      sessionId: null,
    };
  }
  return {
    expiresAtIso: grant.expiresAtIso,
    importLine,
    issuedAtIso: grant.issuedAtIso,
    page: unsetFieldAsNull({ key: "page", record: grant }),
    reason: grant.reason,
    sequence,
    sessionId: grant.sessionId,
  };
}

/**
 * The row operations over the fake's state.
 *
 * @param state the fake
 * @returns the rows one "connection" offers
 */
function rowsOver({ state }: { state: BrowserBreakGlassFakeState }): BrowserBreakGlassRows {
  const nextSequence = (): number => state.rows.reduce((top, row) => Math.max(top, row.sequence), 0) + 1;
  return {
    claim: async ({ source }) => {
      if (state.marker !== undefined) {
        return ok(false);
      }
      const records = source.state === "present" ? source.records : [];
      state.marker = records.length;
      for (const entry of records) {
        state.rows.push(storedOf({ grant: entry.grant, importLine: entry.line, sequence: nextSequence() }));
      }
      return ok(true);
    },
    close: async () => {
      state.closes += 1;
      if (state.closeFailure !== undefined) {
        throw new Error(state.closeFailure);
      }
    },
    marker: async () => {
      if (state.marker === undefined) {
        return ok(undefined);
      }
      return ok({ records: state.marker, tableHasRows: state.rows.length > 0 });
    },
    readForSession: async ({ sessionId }) => {
      if (state.readFailure !== undefined) {
        return err({ doing: "read this session's browser break-glass grants", reason: state.readFailure });
      }
      return ok(state.rows.filter((row) => row.sessionId === sessionId).toSorted((a, b) => a.sequence - b.sequence));
    },
    record: async ({ grant }) => {
      if (state.recordFailure !== undefined) {
        return err({ doing: "record a browser break-glass grant", reason: state.recordFailure });
      }
      const sequence = nextSequence();
      state.rows.push(storedOf({ grant, importLine: null, sequence }));
      return ok({
        sequence,
        takenBySession: state.rows.filter((row) => row.sessionId === grant.sessionId).length,
      });
    },
  };
}

/**
 * A fresh fake store, empty and open, whose retired journal is absent unless a test says otherwise.
 *
 * @param legacy what the retired journal read answers
 * @returns the state and the port over it
 */
export function browserBreakGlassFake({
  legacy = ok({ state: "absent" }),
}: {
  legacy?: Result<ImportSource<BrowserBreakGlassImportEntry>, BrowserBreakGlassError>;
} = {}): BrowserBreakGlassFake {
  const state: BrowserBreakGlassFakeState = {
    closeFailure: undefined,
    closes: 0,
    connection: "open",
    legacy,
    legacyReads: 0,
    marker: undefined,
    readFailure: undefined,
    recordFailure: undefined,
    rows: [],
  };
  const seams: BrowserBreakGlassSeams = {
    connect: async () => {
      if (state.connection === "unavailable") {
        return err(BrowserBreakGlassErrors.storeUnavailable({ doing: "be opened", reason: "connection refused" }));
      }
      return ok(rowsOver({ state }));
    },
    readImportFile: () => {
      state.legacyReads += 1;
      return state.legacy;
    },
  };
  return { port: storeBrowserBreakGlassPort({ seams }), state };
}
