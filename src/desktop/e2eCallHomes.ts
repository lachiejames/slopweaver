/**
 * Which home each half of a `slopweaver desktop e2e --call` run reads and writes — the pure half of the proof home.
 *
 * A change to the console voice could never be proven on a real call before it landed: a worktree's console is not
 * the owner's, and `talk transcript` refuses a console that is not the owner's writing the live talk store
 * (`src/cli/commands/talk/consoleOrigin.ts`), so the leg refused before launch and every voice pull request landed owing
 * its proof. That refusal stays exactly as it is. What changes is where a worktree's calls go: `--proof-home <dir>`
 * starts the worktree's console on that fresh, isolated home, so its calls are recorded THERE — a home the console
 * gate admits, holding no `profile.json` and no link into the owner's — and the proof exists before the merge.
 *
 * Two homes, never confused:
 *
 * - **the owner's home** keeps every read that protects the owner — the on-call hold, the leg's lock, a call of the
 *   owner's still open in the live store — and pays for the call: the test instance's offer routes its plan from the
 *   owner's register, read in place (`talk offer --plan-home`), so no register or credential is copied anywhere;
 * - **the call store home** is where the target console records its calls, and so where every piece of call evidence
 *   is read: the owner's for the owner's console, the proof home for a worktree's.
 */
import { resolve } from "node:path";

import type { ConsoleRunRecord } from "../checkouts/consoleBuild.js";
import { err, ok, type Result } from "../lib/result.js";
import { type DesktopE2eError, DesktopE2eErrors } from "./e2eErrors.js";

/** The homes one run reads and writes. */
export interface E2eCallRunHomes {
  /** The owner's live home: the on-call hold, the leg's lock and the paying plan's register. */
  readonly ownerHome: string;
  /** Where the target console records its calls, so where the leg reads every call's evidence. */
  readonly callStoreHome: string;
  /** The proof home the run starts the worktree's console on; `undefined` when the console is the owner's. */
  readonly proofHome: string | undefined;
}

/**
 * The homes a run takes. With no call, or on a console the owner declares, every role is the owner's home and
 * `--proof-home` is refused; a worktree's console placing calls needs a proof home, its call store.
 *
 * @param calling whether the run places any call: a scenario, or a card the console's inventory names
 * @param checkout the checkout the run resolved, its symlinks resolved
 * @param declared every main checkout the owner's profile declares and git confirms, canonical
 * @param ownerHome the owner's live home (`--home`, else this machine's)
 * @param proofHome `--proof-home`, resolved, when it was passed
 * @returns the homes, or why the run cannot take them
 */
export function callRunHomes({
  calling,
  checkout,
  declared,
  ownerHome,
  proofHome,
}: {
  calling: boolean;
  checkout: string;
  declared: readonly string[];
  ownerHome: string;
  proofHome: string | undefined;
}): Result<E2eCallRunHomes, DesktopE2eError> {
  const owners = { callStoreHome: ownerHome, ownerHome, proofHome: undefined };
  if (!calling) {
    if (proofHome !== undefined) {
      return err(DesktopE2eErrors.callProofHomeUnwanted({ why: "no-call" }));
    }
    return ok(owners);
  }
  const ownerConsole = declared.some((path) => resolve(path) === resolve(checkout));
  if (ownerConsole) {
    if (proofHome !== undefined) {
      return err(DesktopE2eErrors.callProofHomeUnwanted({ why: "owner-console" }));
    }
    return ok(owners);
  }
  if (proofHome === undefined) {
    return err(DesktopE2eErrors.callProofHomeRequired({ checkout, declared }));
  }
  return ok({ callStoreHome: proofHome, ownerHome, proofHome });
}

/**
 * Whether the run record a worktree's console left proves that console records its calls in the proof home: a record
 * for this checkout, carrying a home (one written before the field proves none), and that home the proof home.
 *
 * @param checkout the checkout whose console the run started, canonical
 * @param proofHome the proof home, canonical
 * @param record the checkout's run record, `undefined` when there is none
 * @returns the record, or why it proves nothing
 */
export function proofConsoleRecordVerdict({
  checkout,
  proofHome,
  record,
}: {
  checkout: string;
  proofHome: string;
  record: ConsoleRunRecord | undefined;
}): Result<ConsoleRunRecord, DesktopE2eError> {
  if (record === undefined) {
    return err(DesktopE2eErrors.callConsoleHomeUnproven({ checkout, detail: "no console run record was written" }));
  }
  if (resolve(record.worktree) !== resolve(checkout)) {
    const detail = `the run record names ${record.worktree}, not this checkout`;
    return err(DesktopE2eErrors.callConsoleHomeUnproven({ checkout, detail }));
  }
  if (record.home === undefined) {
    const detail = "its run record carries no home (written by a docs-site.sh from before the field)";
    return err(DesktopE2eErrors.callConsoleHomeUnproven({ checkout, detail }));
  }
  if (resolve(record.home) !== resolve(proofHome)) {
    const detail = `it serves on ${record.home}, not the proof home ${proofHome}`;
    return err(DesktopE2eErrors.callConsoleHomeUnproven({ checkout, detail }));
  }
  return ok(record);
}

/**
 * Whether a console run record read again is still exactly the one the run proved, so a server swapped in since is
 * never taken for it — neither launched against nor stopped.
 *
 * @param proved the record the run proved
 * @param now the record read now, `undefined` when there is none
 * @returns whether they are the same server on the same home
 */
export function sameConsoleRecord({
  proved,
  now,
}: {
  proved: ConsoleRunRecord;
  now: ConsoleRunRecord | undefined;
}): boolean {
  return (
    now !== undefined &&
    now.pid === proved.pid &&
    now.port === proved.port &&
    now.startedIso === proved.startedIso &&
    now.home === proved.home &&
    now.worktree === proved.worktree &&
    now.production?.sha === proved.production?.sha &&
    now.production?.slot === proved.production?.slot
  );
}

/**
 * Whether the process a proved record names is still the one the run proved. An unchanged record is not enough: a
 * server that died leaving its record behind frees its pid for whatever starts next — another console on the same
 * port included — and a signal-0 probe answers for that newcomer. The start stamp is what tells them apart, so a
 * stamp `ps` could not give, or a zombie, never stands.
 *
 * @param identity the pid's process as it stands now (`processIdentityOf`)
 * @param provedStart the start stamp read when the run proved the console
 * @returns whether the same live process still holds the pid
 */
export function proofProcessStands({
  identity,
  provedStart,
}: {
  identity: { readonly running: boolean; readonly start: string | undefined; readonly zombie: boolean };
  provedStart: string;
}): boolean {
  return identity.running && !identity.zombie && identity.start === provedStart;
}

/**
 * The distinct homes whose call stores may hold a call the leg did not place: the call store home, and the owner's when
 * it is another, so a call of the owner's open in the live store still holds a proof run.
 *
 * @param homes the run's homes
 * @returns each home once, the call store's first
 */
export function callStoreHomesToWatch({
  homes,
}: {
  homes: Pick<E2eCallRunHomes, "callStoreHome" | "ownerHome">;
}): readonly string[] {
  if (resolve(homes.callStoreHome) === resolve(homes.ownerHome)) {
    return [homes.callStoreHome];
  }
  return [homes.callStoreHome, homes.ownerHome];
}
