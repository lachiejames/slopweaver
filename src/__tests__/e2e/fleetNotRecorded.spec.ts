/**
 * Fleet on a home whose supervisor tick has never run. The lane's worker home records a landing reading and nothing
 * else, so every Fleet reading the tick records (reconcile, wake, listener, capacity, ceiling, why, burn) is genuinely
 * absent: `reading last` exits 3 `NO_READING`, the allowlist row declares it, and the page draws the absence in words
 * naming who records it, never the "could not be read" mark a failed read draws.
 *
 * Each view is checked where its words draw. Now joins the reconcile only to a recorded session check, which this home
 * has not got either, so its Agents tile draws the designed empty state and the reconcile's note lives on Next.
 */
import { type Page } from "@playwright/test";

import { recordRequestTimings } from "./fixtures/requestTimings.js";
import { expect, LIVE_READ_TIMEOUT_MS, test } from "./fixtures/test.js";

/** The subjects a Fleet reading the tick records is named by in a failed-read mark, any one of which is the defect. */
const TICK_READINGS = /reconcile|wake|listen|capacity|ceiling|why|burn/i;

/** The health line with both its facts answered as never recorded (`site/components/live/MachineHealth.tsx`). */
const HEALTH_LINE_NOT_RECORDED =
  /listener not recorded yet, and the supervisor tick records it\s*·\s*machine not recorded yet, and the supervisor tick records it/u;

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

test("Fleet's Now view says the machine's readings are not recorded yet, never a failed read", async ({ page }) => {
  // A measurement of where the page's time goes, not a check (`./fixtures/requestTimings.ts`).
  const timings = recordRequestTimings({ page });
  try {
    await page.goto("/fleet");
    timings.mark({ step: "navigated" });
    // Both halves of the health line, the listener and the machine, which are text in ONE paragraph: matching either
    // half alone would pass while the other was still loading.
    await expect(page.getByText(HEALTH_LINE_NOT_RECORDED)).toBeVisible({ timeout: LIVE_READ_TIMEOUT_MS });
    timings.mark({ step: "health line drawn" });
    await expect(page.getByText("Fleet activity will appear here.")).toBeVisible({ timeout: LIVE_READ_TIMEOUT_MS });
    timings.mark({ step: "agents empty state drawn" });
    expect(await tickReadingFailures({ page })).toEqual([]);
  } finally {
    await timings.report({ label: "now" });
  }
});

test("Fleet's Next view says the board reconcile is not recorded yet, never a failed read", async ({ page }) => {
  const timings = recordRequestTimings({ page });
  try {
    await page.goto("/fleet?view=next");
    timings.mark({ step: "navigated" });
    await expect(
      page.getByText("The board reconcile is not recorded yet. The supervisor tick records it."),
    ).toHaveCount(2, { timeout: LIVE_READ_TIMEOUT_MS });
    timings.mark({ step: "reconcile notes drawn" });
    expect(await tickReadingFailures({ page })).toEqual([]);
  } finally {
    await timings.report({ label: "next" });
  }
});
