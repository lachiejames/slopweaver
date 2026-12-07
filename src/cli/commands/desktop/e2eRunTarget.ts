/**
 * Which checkout a `desktop e2e` run reads its console from, and which home each half of the run takes: the owner's home
 * for the on-call hold and the lock, and for the calls either the owner's or — for a call leg on a worktree's console —
 * the vetted proof home (`../../../desktop/e2eCallHomes.ts` says why). Split from `./e2eRun.ts`, which runs the walk.
 */
import { existsSync, realpathSync } from "node:fs";

import { err, ok, type Result } from "#lib/result.js";
import { walkChecksServingBuild } from "../../../builtCli/servingCheckout.js";
import { checkServingCheckoutBuild } from "../../../builtCli/servingCheckoutRead.js";
import { callRunHomes, type E2eCallRunHomes } from "../../../desktop/e2eCallHomes.js";
import { type DesktopE2eError, DesktopE2eErrors } from "../../../desktop/e2eErrors.js";
import { checkoutForRunningRepo } from "../../../live/checkout/checkoutForRepo.js";
import { gitConfirmsMainWorktree, ownerDeclaredCheckouts } from "../talk/consoleOrigin.js";
import { prepareProofHome } from "./e2eProofConsole.js";

/** The checkout a run reads its console from, and which home each half of it takes. */
export interface E2eRunTarget {
  readonly checkout: string;
  readonly homes: E2eCallRunHomes;
}

/**
 * The checkout the instance reads its console from — the named one, or the declared main checkout of this repository
 * — and the homes the run takes (`callRunHomes`), the proof home made and vetted; then its built CLI judged fit to serve
 * the walk's console, when the walk checks it at all (`walkChecksServingBuild`).
 *
 * @param calling whether the run places calls or reads the card inventory, either of which records into a talk store
 * @param checkout `--checkout`, resolved, `undefined` for this repository's declared main checkout
 * @param proofHome `--proof-home`, resolved
 * @param home the owner's state home, whose profile declares the main checkouts
 * @returns the target, or why none resolved — a worktree call leg with no fit proof home, or a stale build
 */
export function e2eRunTargetOf({
  calling,
  checkout,
  proofHome,
  home,
}: {
  calling: boolean;
  checkout: string | undefined;
  proofHome: string | undefined;
  home: string;
}): Result<E2eRunTarget, DesktopE2eError> {
  return targetOf({ calling, checkout, home, proofHome }).andThen((target) =>
    servingBuildChecked({ checkoutWasNamed: checkout !== undefined, dir: target.checkout }).map(() => target),
  );
}

/**
 * The checkout and its homes, before the build check.
 *
 * @returns the target, or why none resolved
 */
function targetOf({
  calling,
  checkout: named,
  proofHome,
  home,
}: {
  calling: boolean;
  checkout: string | undefined;
  proofHome: string | undefined;
  home: string;
}): Result<E2eRunTarget, DesktopE2eError> {
  if (named === undefined) {
    return checkoutForRunningRepo({ home, verb: "desktop e2e" })
      .mapErr((problems) => DesktopE2eErrors.checkoutUnresolved({ detail: problems.join("; ") }))
      .andThen((checkout) =>
        callRunHomes({ calling, checkout, declared: [checkout], ownerHome: home, proofHome }).map((homes) => ({
          checkout,
          homes,
        })),
      );
  }
  // Compared, and then launched, as the real path, so a symlink to the owner's checkout is the owner's checkout and one retargeted
  // after the check moves nothing; the list is the console gate's own, read from the owner's account's home whatever `--home`
  // names, and already canonical.
  const checkout = calling ? realOf({ path: named }) : named;
  // The gate also needs git to confirm a main worktree, so a declared linked worktree is not the owner's either.
  const declared = calling ? ownerDeclaredCheckouts().filter((root) => gitConfirmsMainWorktree({ root })) : [];
  const planned = callRunHomes({ calling, checkout, declared, ownerHome: home, proofHome });
  if (planned.isErr()) {
    return err(planned.error);
  }
  if (planned.value.proofHome === undefined) {
    return ok({ checkout, homes: planned.value });
  }
  return prepareProofHome({ ownerHome: home, path: planned.value.proofHome }).map((real) => ({
    checkout,
    homes: { ...planned.value, callStoreHome: real, proofHome: real },
  }));
}

/**
 * The checkout, once its built CLI has been judged fit to serve the walk's console — when the walk checks it at all.
 *
 * @param checkoutWasNamed whether `--checkout` named it, which decides whether the check applies
 * @param dir the checkout the instance reads its console from
 * @returns the same checkout, or the stale-build refusal naming `slopweaver dev build`
 */
function servingBuildChecked({
  checkoutWasNamed,
  dir,
}: {
  checkoutWasNamed: boolean;
  dir: string;
}): Result<string, DesktopE2eError> {
  const checks = walkChecksServingBuild({ checkoutWasNamed, mainWorktree: gitConfirmsMainWorktree({ root: dir }) });
  if (!checks) {
    return ok(dir);
  }
  return checkServingCheckoutBuild({ checkout: dir }).map(() => dir);
}

/**
 * A path with its symlinks resolved, or the path as given when nothing is there to resolve — the launch then fails on
 * it by name.
 *
 * @param path the checkout as named
 * @returns the real path
 */
function realOf({ path }: { path: string }): string {
  if (!existsSync(path)) {
    return path;
  }
  return realpathSync(path);
}
