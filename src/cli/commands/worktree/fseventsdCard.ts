/**
 * Fire the `fseventsd-bloated` monitor from the prune's balloon stand-down, so the restart card does not wait on a
 * supervisor tick that may never come.
 *
 * MEASURED: fseventsd pid 582 sat at a 7.4 GB footprint, over the 2 GiB line, for some eleven hours, and no card
 * was ever posted for it: `grep -c 'mon-fsev-582' "$SLOPWEAVER_HOME/hand-steps/steps.jsonl"` reads 0. The only
 * producer was `supervisor tick open` (`../../../supervisor/scratch/fleetReadings.ts`), and on the last Claude plan
 * the chair has no timer sweep (`skills/supervisor/reference/model-tiering.md`), so it ticks only when something
 * wakes it. The hourly and threshold prunes are hook-driven (`../../../worktree/pruneTrigger.ts`), and their
 * stand-down line already told the reader to restart "as the fseventsd-bloated card asks"
 * (`../../../worktree/fseventsdBalloon.ts`), a card only the tick could post.
 *
 * In-process through `monitor check --only fseventsd-bloated --fire`, exactly as `../turn/signInCard.ts` fires its
 * monitor, so a card goes through the monitor's own posting path. Cards are keyed by pid (`mon-fsev-<pid>`) and the
 * open card is the pass's memory, so while a balloon's card stays open every later stand-down on it posts nothing.
 * A card the owner settles while the same pid is still over the line posts again as `mon-fsev-<pid>.2`: that is the
 * monitor lane's arrival rule (`skills/monitor/SKILL.md` § "Arrival only, no clock anywhere"), the same from the tick.
 */
import { logger } from "../../../lib/logger.js";
import { readFseventsdBalloonHold } from "../../../worktree/fseventsdBalloon.js";
import { EXIT_EXPECTED_EMPTY } from "../../exitCodes.js";
import { runMonitorCheck } from "../monitor/check.js";
import { hostedPassDeps, type MonitorDeps, productionMonitorDeps } from "../monitor/deps.js";

/**
 * Run the `fseventsd-bloated` pass once: it posts a card for a newly ballooned pid and settles one that recovered.
 *
 * @param home the state home the prune runs under, which the pass's hand register lives in
 * @param bySession who the pass records as posting
 * @param deps the monitor seams — `productionMonitorDeps()` from the prune, plain fakes from a test
 * @returns the pass's exit code, which the prune reports and never returns as its own
 */
export async function fireFseventsdBloated({
  home,
  bySession,
  deps,
}: {
  home: string;
  bySession: string;
  deps: MonitorDeps;
}): Promise<number> {
  const code = await runMonitorCheck({
    // The prune's `--json` caller owns stdout, so the pass reports on stderr.
    deps: hostedPassDeps({ deps }),
    rest: ["--only", "fseventsd-bloated", "--fire", "--by-session", bySession, "--home", home],
  });
  if (code !== 0) {
    logger.error({
      msg:
        `worktree prune: the fseventsd-bloated card pass exited ${String(code)}; the next prune that stands down ` +
        "on the balloon runs `slopweaver monitor check --only fseventsd-bloated --fire` again",
    });
  }
  return code;
}

/**
 * The prune's stand-down on a ballooned fseventsd: say why on stderr, fire the card pass, and exit expected-empty.
 *
 * Whatever the pass returns, the stand-down still exits expected-empty. A failed card pass is reported by
 * {@link fireFseventsdBloated}. Turning it into a prune failure would report a balloon the prune correctly stepped
 * aside for as a failed prune. A thrown exception is not caught: that is a programming fault, never an
 * expected-empty run.
 *
 * @param holdLine the stand-down line `fseventsdBalloonHold` wrote
 * @param fire the card pass, injected so a test drives this branch without the real `ps` and `top`
 * @returns `EXIT_EXPECTED_EMPTY`, always
 */
export async function standDownForFseventsdBalloon({
  holdLine,
  fire,
}: {
  holdLine: string;
  fire: () => Promise<number>;
}): Promise<number> {
  // stderr, so a `--json` caller's stdout stays one document or nothing.
  logger.error({ msg: holdLine });
  await fire();
  return EXIT_EXPECTED_EMPTY;
}

/**
 * The prune's balloon check, before its lock and its scan: read fseventsd's sizes and, when either is over the
 * prune's line, stand down through {@link standDownForFseventsdBalloon} with the production card pass. The real
 * `ps` and `top` are read here, so a test drives the two functions above instead.
 *
 * @param home the state home the prune runs under
 * @returns `EXIT_EXPECTED_EMPTY` when the prune stood down, or `undefined` when fseventsd is under the line and the
 *   prune goes on
 */
export async function standDownIfBallooned({ home }: { home: string }): Promise<number | undefined> {
  const holdLine = readFseventsdBalloonHold({ home });
  if (holdLine === null) {
    return undefined;
  }
  return standDownForFseventsdBalloon({
    fire: () => fireFseventsdBloated({ bySession: "worktree prune", deps: productionMonitorDeps(), home }),
    holdLine,
  });
}
