/**
 * Where every Codex pass record lives: the store's `codex_pass` rows, the ONLY authority for a pass's record and
 * its artifact. A gate, a status read and a landing all read through this port, and every pass publishes through
 * it, so no reader can see a pass the writer did not store, nor the writer store one no reader sees.
 *
 * The port is injected into every reader beside the fallback register's, and production's is
 * {@link codexPassPort}. A unit test passes `src/__tests__/codexPassFixture.ts`'s in-memory port, the real
 * orchestration over a `Map`. `$SLOPWEAVER_HOME/orchestration/` is no longer read by any of them: it is a
 * legacy source `store import-fleet --only codex` reads once.
 */
import type { Result } from "#lib/result.js";

import type { LedgerScan } from "./ledgerStore.js";
import type { CodexPassStoreError } from "./passStoreErrors.js";
import { storeCodexPassPort } from "./passStorePort.js";
import { productionCodexPassSeams } from "./passStoreRows.js";
import type { CodexArtifactRecord } from "./types.js";

/** Every read and write of the Codex pass register, each answering a typed refusal rather than throwing. */
export interface CodexPassPort {
  /** Store one finished pass, refusing an id already stored; answers the artifact text it stored. */
  readonly publish: (request: {
    readonly home: string;
    readonly record: CodexArtifactRecord;
  }) => Promise<Result<{ readonly artifactText: string }, CodexPassStoreError>>;
  /** One pass's record, or undefined when no row carries the id or its bytes will not decode. */
  readonly read: (request: {
    readonly home: string;
    readonly artifactId: string;
  }) => Promise<Result<CodexArtifactRecord | undefined, CodexPassStoreError>>;
  /** One pass's artifact text, or undefined when no row carries the id or the pass wrote none. */
  readonly readArtifact: (request: {
    readonly home: string;
    readonly artifactId: string;
  }) => Promise<Result<string | undefined, CodexPassStoreError>>;
  /** Every stored pass, folded into the ledger's scan. */
  readonly scan: (request: { readonly home: string }) => Promise<Result<LedgerScan, CodexPassStoreError>>;
}

/**
 * The production Codex pass register: the store.
 *
 * @returns the port
 */
export function codexPassPort(): CodexPassPort {
  return storeCodexPassPort({ seams: productionCodexPassSeams() });
}
