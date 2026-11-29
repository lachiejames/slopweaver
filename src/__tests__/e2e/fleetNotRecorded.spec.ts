/**
 * Fleet on a home whose supervisor tick has never run. The lane's worker home records a landing reading and nothing
 * else, so every Fleet reading the tick records (reconcile, wake, listener, capacity, ceiling, why, burn) starts
 * genuinely absent: `reading last` exits 3 `NO_READING`, the allowlist row declares it, and the page draws the absence
 * in words naming who records it, never the "could not be read" mark a failed read draws.
 *
 * Three of those readings are the page's own to take now (`site/lib/syncVerbs.ts`). So each view is checked after its
 * own opening sync has answered: the listener and the board reconcile are then RECORDED, by the page, while the
 * machine capacity — which spends a token at Anthropic, and stays the tick's — still says only the tick records it.
 * Waiting on the sync's own response is what makes this deterministic: asserting the not-recorded words at first draw
 * would pass or fail on whether the sync had landed yet.
 */
import { type Page, type Response } from "@playwright/test";

import { recordRequestTimings } from "./fixtures/requestTimings.js";
import { expect, LIVE_READ_TIMEOUT_MS, test } from "./fixtures/test.js";

/** The subjects a Fleet reading the tick records is named by in a failed-read mark, any one of which is the defect. */
const TICK_READINGS = /reconcile|wake|listen|capacity|ceiling|why|burn/i;

/**
 * The health line once the page has recorded its own listener reading (`site/components/live/MachineHealth.tsx`): an
 * empty home's `listen status` grades it `unarmed`, and the machine is still the tick's alone.
 */
const HEALTH_LINE_LISTENER_RECORDED =
  /listener unarmed\s*·\s*machine not recorded yet, and only the supervisor tick records it/u;

/** The note each reconcile tile on Next draws while nothing has recorded one (`site/lib/readingRecorder.ts`). */
const RECONCILE_NOT_RECORDED =
  "The board reconcile is not recorded yet. Opening this page records it, as the supervisor tick does.";

/**
 * Every failed-read mark on the page that names a reading the tick records.
 *
 * @returns the marks' labels, empty when none names one
 */
async function tickReadingFailures({ page }: { page: Page }): Promise<readonly string[]> {
  const labels = await page
    .locator('[aria-label*="could not be read"]')
    .evaluateAll((marks) => marks.map((mark) => mark.getAttribute("aria-label")));
  return labels.filter((label): label is string => label !== null && TICK_READINGS.test(label));
}

/**
 * The response to the page's own opening sync for one slug, armed before the page is opened so it cannot be missed.
 *
 * @param slug the `syncVerbs.ts` row the page takes
 * @returns the response, once the route answers
 */
async function openingSync({ page, slug }: { page: Page; slug: string }): Promise<Response> {
  return page.waitForResponse((response) => new URL(response.url()).pathname === `/api/sync/${slug}`, {
    timeout: LIVE_READ_TIMEOUT_MS,
  });
}

/**
 * Whether a live read's body carries a reading the page itself took: the envelope's `by` is the sync rows' `sync-now`.
 *
 * @param body the `/api/live/<slug>` route's JSON
 * @returns whether the reading it holds was recorded by a page
 */
function holdsPageReading({ body }: { body: unknown }): boolean {
  if (typeof body !== "object" || body === null || !("payload" in body)) {
    return false;
  }
  const { payload } = body;
  return typeof payload === "object" && payload !== null && "by" in payload && payload.by === "sync-now";
}

/**
 * The first live read of one slug that answers with a reading the page itself took — the positive witness that the
 * page recorded it and drew from it, where a not-recorded note merely gone could also be a page still loading.
 *
 * @param slug the `liveVerbs.ts` row the page reads the reading back through
 * @returns the response, once one holds the page's reading
 */
async function pageReadingRead({ page, slug }: { page: Page; slug: string }): Promise<Response> {
  return page.waitForResponse(
    async (response) =>
      new URL(response.url()).pathname === `/api/live/${slug}` && holdsPageReading({ body: await response.json() }),
    { timeout: LIVE_READ_TIMEOUT_MS },
  );
}

test("Fleet's Now view records the listener itself, and says only the tick records the machine", async ({ page }) => {
  // A measurement of where the page's time goes, not a check (`./fixtures/requestTimings.ts`).
  const timings = recordRequestTimings({ page });
  try {
    const listenerSync = openingSync({ page, slug: "listener-status" });
    const listenerRead = pageReadingRead({ page, slug: "listener-reading" });
    await page.goto("/fleet");
    timings.mark({ step: "navigated" });
    expect(await (await listenerSync).json()).toMatchObject({ ok: true });
    timings.mark({ step: "listener recorded" });
    expect((await listenerRead).status()).toBe(200);
    timings.mark({ step: "listener re-read" });
    // Both halves of the health line, the listener and the machine, which are text in ONE paragraph: matching either
    // half alone would pass while the other was still loading.
    await expect(page.getByText(HEALTH_LINE_LISTENER_RECORDED)).toBeVisible({ timeout: LIVE_READ_TIMEOUT_MS });
    timings.mark({ step: "health line drawn" });
    expect(await tickReadingFailures({ page })).toEqual([]);
  } finally {
    await timings.report({ label: "now" });
  }
});

test("Fleet's Next view records the board reconcile itself on opening, never a failed read", async ({ page }) => {
  const timings = recordRequestTimings({ page });
  try {
    const reconcileSync = openingSync({ page, slug: "handover-reconcile" });
    const reconcileRead = pageReadingRead({ page, slug: "reconcile-reading" });
    await page.goto("/fleet?view=next");
    timings.mark({ step: "navigated" });
    expect(await (await reconcileSync).json()).toMatchObject({ ok: true });
    timings.mark({ step: "reconcile recorded" });
    expect((await reconcileRead).status()).toBe(200);
    timings.mark({ step: "reconcile re-read" });
    // The page re-read the reading its sync recorded, so both tiles' not-recorded notes give way to what it holds.
    await expect(page.getByText(RECONCILE_NOT_RECORDED)).toHaveCount(0, { timeout: LIVE_READ_TIMEOUT_MS });
    timings.mark({ step: "reconcile notes gone" });
    expect(await tickReadingFailures({ page })).toEqual([]);
  } finally {
    await timings.report({ label: "next" });
  }
});
