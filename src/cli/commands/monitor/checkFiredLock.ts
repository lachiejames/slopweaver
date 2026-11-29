/**
 * A fired `monitor check`'s lock lifecycle: hold the home's one fired-pass lock around the pass body, release it,
 * and only THEN run the sources' deferred evidence.
 *
 * The lock covers the body from its Done reconciliation through its fired stages, report and push, so two producers
 * firing at once never both read "no card open" and post the same fault twice (`../../../monitor/firedPassLock.ts`).
 * The evidence is held OUT of it because the onset capture's `log` read may take its 120 s bound while a second
 * fired pass waits about 30 s and then posts nothing. Never run from `finally`: a body that threw runs no evidence
 * (`../../../monitor/deferredEvidence.ts`).
 */
import { createDeferredEvidenceHolder, type DeferredEvidenceHolder } from "../../../monitor/deferredEvidence.js";
import { holdFiredPassLock } from "../../../monitor/firedPassLock.js";
import { EXIT_ERROR } from "../../exitCodes.js";

/**
 * Run one fired pass body under the fired-pass lock, then its held evidence once the lock is released.
 *
 * @param home the state home the lock lives under
 * @param now the clock each lock attempt is stamped at
 * @param writeDiagnostic where a lock this pass could not hold is reported
 * @param body the pass itself, handed the lease's fence and the holder its evidence goes into unrun
 * @returns the body's exit code, or `EXIT_ERROR` when the lock was never held and no body ran
 */
export async function underFiredPassLock({
  home,
  now,
  writeDiagnostic,
  body,
}: {
  home: string;
  now: () => string;
  writeDiagnostic: (line: string) => void;
  body: (held: { stillHeld: () => boolean; evidenceHolder: DeferredEvidenceHolder }) => Promise<number>;
}): Promise<number> {
  const held = await holdFiredPassLock({ home, now, wait: waitMs });
  if (held.isErr()) {
    writeDiagnostic(`monitor check: ${held.error}`);
    return EXIT_ERROR;
  }
  const evidenceHolder = createDeferredEvidenceHolder();
  let code: number;
  try {
    code = await body({ evidenceHolder, stillHeld: held.value.stillHeld });
  } finally {
    held.value.release();
  }
  evidenceHolder.run();
  return code;
}

/** Wait on the machine clock — the fired-pass lock's backoff. */
async function waitMs({ ms }: { ms: number }): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
