/**
 * The admission callback both `codex plan` and `codex review` ask before a pass is routed — the CLI shell's
 * half of the duplicate-pass gate, whose pure decision is `../../../codex/passAdmission.ts`.
 */
import type { ExactPassKey } from "../../../codex/duplicate.js";
import {
  ALLOW_DUPLICATE_CODEX_PASS_ENV,
  admitFromLedger,
  duplicateHatchOpen,
  type PassAdmission,
  readAdmissionLedger,
} from "../../../codex/passAdmission.js";
import type { CodexPassPort } from "../../../codex/passPort.js";

/**
 * Ask admission whether a pass may run, at the moment it is about to.
 *
 * Asked when the pass's own turn comes rather than before the fan-out, which is the whole point for a
 * review: a property queued behind three others asks when its slot opens, so it sees any record those three
 * published while it was waiting. Asked before routing, the scratch workspace, the snapshot and the model
 * turn (`./passRoute.ts`), so a refusal costs nothing — not even a fleet read.
 *
 * A zero-parameter callback, so the shape carries no argument order to get wrong. It awaits the store's ledger and
 * answers the SYNCHRONOUS decision, which the caller makes in the same step that starts the pass, so no await sits
 * between keying the pass and its tree freeze.
 */
export type PassAdmit = () => Promise<() => PassAdmission>;

/**
 * The admission callback a pass asks when it starts — reading the ledger fresh each time.
 *
 * A CLOSURE over the roots rather than a precomputed decision, because `fanOutReview` runs properties
 * concurrently and a property that waited for a slot must see what finished while it waited.
 *
 * **The KEY is a thunk too, and that is a correction.** It was a value computed before the pass started, and
 * a Codex review pointed out what that means for a plan pass: the key names a HEAD, another process can
 * advance the branch between the capture and the admission, and the closure then refuses the pass at the NEW
 * HEAD using the OLD one's record — a pass that has never run, refused for being a duplicate of a different
 * commit. Building the key when admission is asked closes it. The review arm passes a constant thunk, and
 * correctly so: a review is keyed to a diff that was frozen before any of this.
 *
 * @param home the Slopweaver home whose store holds the ledger
 * @param keyAt builds the pass's exact key AT admission time, or returns undefined when it cannot be keyed
 * @param passPort the pass register the ledger is read from
 * @param repoRoot the checkout whose records count
 * @returns a zero-argument callback that reads the ledger and answers the synchronous decision
 */
export function admitFor({
  home,
  keyAt,
  passPort,
  repoRoot,
}: {
  home: string;
  keyAt: () => ExactPassKey | undefined;
  passPort: CodexPassPort;
  repoRoot: string;
}): PassAdmit {
  return async () => {
    const ledger = await readAdmissionLedger({ home, passPort, repoRoot });
    return () =>
      admitFromLedger({
        hatchOpen: duplicateHatchOpen({ env: process.env[ALLOW_DUPLICATE_CODEX_PASS_ENV], flag: false }),
        key: keyAt(),
        ledger,
      });
  };
}
