/**
 * The Automations page draws each automation in the one context its definition states, and the sidebar's switch moves
 * the page between them. Three synthetic rows sit in the worker's own throwaway home: one stating `team`, one stating
 * `self`, and one stating neither, which the `self` context draws marked as a finding.
 *
 * The rows are written through the store's `recipe-definitions` register, against the run's store, rather than as
 * files: a retired definition file is imported once, and a page an earlier spec opened on this worker may already have
 * claimed that import.
 */
import { unwrap } from "../../lib/result.js";
import { recipeDefinitionPort } from "../../live/automation/definitionPort.js";
import { againstRunStore, RUN_STORE_URL_ENV } from "./fixtures/consoleSeed.js";
import { expect, LIVE_READ_TIMEOUT_MS, test } from "./fixtures/test.js";

/** The row the team context draws. */
const TEAM_ROW = "acme-cycle-briefing";

/** The row the Slopweaver context draws. */
const SELF_ROW = "acme-store-compact";

/** The row stating no workspace, drawn in the Slopweaver context as a finding. */
const UNPLACED_ROW = "acme-thread-chase";

/** Every seeded definition, each a row the shipped parser reads. */
const DEFINITIONS: readonly Record<string, unknown>[] = [
  {
    cadence: "0 8 * * 1-5",
    destination: { kind: "local-atlas" },
    effect: "read",
    enabled: true,
    kind: "linear-briefing",
    onMissed: "skip",
    params: { argv: ["cycle", "reconcile", "--verify", "--write"] },
    recipeId: TEAM_ROW,
    schemaVersion: 1,
    workspace: "team",
  },
  {
    cadence: "30 2 * * *",
    destination: { kind: "local-atlas" },
    effect: "read-write",
    enabled: true,
    kind: "verb-run",
    onMissed: "skip",
    params: { argv: ["compact", "run"] },
    recipeId: SELF_ROW,
    schemaVersion: 1,
    workspace: "self",
  },
  {
    cadence: "0 10 * * 1-5",
    destination: { kind: "local-atlas" },
    effect: "read",
    enabled: true,
    kind: "thread-chase",
    onMissed: "skip",
    params: { argv: ["slack", "awaiting", "--write"] },
    recipeId: UNPLACED_ROW,
    schemaVersion: 1,
  },
];

/**
 * The run's store, which global setup named for the workers.
 *
 *  its URL
 */
function runStoreUrl(): string {
  const url = process.env[RUN_STORE_URL_ENV];
  if (url === undefined || url === "") {
    throw new Error(`${RUN_STORE_URL_ENV} is unset: global setup did not start the run's store`);
  }
  return url;
}

test.describe("the Automations page", () => {
  test.beforeAll(async ({ console }) => {
    await againstRunStore({
      run: async () => {
        const definitions = recipeDefinitionPort();
        for (const definition of DEFINITIONS) {
          const recipeId = String(definition["recipeId"]);
          unwrap(await definitions.create({ document: definition, home: console.home, recipeId }));
        }
      },
      storeUrl: runStoreUrl(),
    });
  });

  test.afterAll(async ({ console }) => {
    await againstRunStore({
      run: async () => {
        const definitions = recipeDefinitionPort();
        for (const definition of DEFINITIONS) {
          const recipeId = String(definition["recipeId"]);
          const stored = unwrap(await definitions.get({ home: console.home, recipeId }));
          if (stored !== undefined) {
            unwrap(await definitions.remove({ expectedRevision: stored.revision, home: console.home, recipeId }));
          }
        }
      },
      storeUrl: runStoreUrl(),
    });
  });

  test("the team context draws only the row stating team, and says the other context holds two", async ({ page }) => {
    await page.goto("/automations?context=work");
    await expect(page.locator(`#${TEAM_ROW}`)).toBeVisible({ timeout: LIVE_READ_TIMEOUT_MS });
    await expect(page.locator(`#${SELF_ROW}`)).toHaveCount(0);
    await expect(page.locator(`#${UNPLACED_ROW}`)).toHaveCount(0);
    await expect(page.getByText(/^2 automations in the Slopweaver context are not shown/)).toBeVisible();
  });

  test("the sidebar's switch moves the page to Slopweaver, which marks the row stating none", async ({ page }) => {
    await page.goto("/automations?context=work");
    await expect(page.locator(`#${TEAM_ROW}`)).toBeVisible({ timeout: LIVE_READ_TIMEOUT_MS });
    const switcher = page.locator("[data-context]").first();
    await switcher.locator('button[aria-haspopup="menu"]').click();
    await page.locator('ul[aria-label="context"] button', { hasText: "Slopweaver" }).click();
    await expect(page.locator('[data-context="slopweaver"]').first()).toBeVisible();
    await expect(page.locator(`#${SELF_ROW}`)).toBeVisible({ timeout: LIVE_READ_TIMEOUT_MS });
    // The mark sits beside the card it is about, in the one wrapper the page draws per automation.
    await expect(page.locator(`div:has(> #${UNPLACED_ROW}) > [data-workspace-finding="unplaced"]`)).toBeVisible();
    await expect(page.locator(`#${TEAM_ROW}`)).toHaveCount(0);
  });
});
