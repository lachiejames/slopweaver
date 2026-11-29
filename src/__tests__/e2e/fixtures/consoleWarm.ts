/**
 * A worker's console warmed before its first test: one live read answered end to end, through the route, its CLI
 * child and back, so the first spec on a worker does not pay the cold start inside its own assertions.
 *
 * Why it exists: `next start` answering its published page (`./consoleWorker.ts`, `untilReady`) proves the server is
 * up, not that it can answer a live read. The first `/api/live/*` request loads that route and starts the first
 * `slopweaver` child, and every live read is its own concurrent child with a 20s kill (`site/lib/liveVerbs.ts`,
 * `FAST_TIMEOUT_MS`; `site/lib/spawnVerb.ts`). Fleet's Now view opens 13 of them at once, so on a cold worker the
 * first test met that cost inside a 45s wait. Run 46230798503 (job 141245917340): the Now spec, first on its worker
 * both times, never drew the health line's words, while the Next spec on a warm worker passed.
 *
 * The read is the seeded landing reading, the one reading a worker's home records (`./consoleSeed.ts`): an answer
 * carrying it proves the home is readable as well as the route warm, and it is none of the readings a spec asserts
 * on. A settled flight is not kept (`site/lib/liveFlights.ts`, `rideOrRun`), so no test is served this answer.
 */

/** The live read the warm-up asks for. */
const WARM_SLUG = "landing-reading";

/**
 * How long the warm-up may take. It sits after `untilReady`'s 60s inside the worker fixture's 120s timeout
 * (`./test.ts`), so a console that cannot answer one read fails its worker with this file's sentence rather than the
 * fixture's bare timeout.
 */
const WARM_CAP_MS = 45_000;

/** How long to wait between two attempts, when one answered without the reading. */
const WARM_RETRY_MS = 500;

/**
 * Why one answer from the route is not the seeded reading, or `undefined` when it is.
 *
 * @param body the route's parsed JSON body
 * @returns the reason, or undefined for an answer carrying the reading
 */
function notWarmBecause({ body }: { body: unknown }): string | undefined {
  if (typeof body !== "object" || body === null || !("ok" in body)) {
    return "the route answered a body that is not a live result";
  }
  if (body.ok === true) {
    return undefined;
  }
  if ("notMeasured" in body && typeof body.notMeasured === "string") {
    return body.notMeasured;
  }
  return "the route answered a failed read with no reason";
}

/**
 * Wait until the worker's console answers one live read with the seeded landing reading, or refuse with the last
 * reason it gave. A readiness wait, the same shape as `untilReady`, never a retry of a test.
 *
 * @param origin the worker's console
 */
export async function untilLiveReadAnswers({ origin }: { origin: string }): Promise<void> {
  const deadline = Date.now() + WARM_CAP_MS;
  let last = "no attempt finished";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/api/live/${WARM_SLUG}`, {
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      });
      if (!response.ok) {
        last = `the route answered HTTP ${String(response.status)}`;
      } else {
        const because = notWarmBecause({ body: await response.json() });
        if (because === undefined) {
          return;
        }
        last = because;
      }
    } catch (cause) {
      last = cause instanceof Error ? cause.message : String(cause);
    }
    await new Promise((resolve) => setTimeout(resolve, WARM_RETRY_MS));
  }
  throw new Error(
    `the console at ${origin} did not answer the live read ${WARM_SLUG} within ${String(WARM_CAP_MS)}ms: ${last}`,
  );
}
