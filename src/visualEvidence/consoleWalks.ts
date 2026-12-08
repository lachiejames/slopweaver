/**
 * The CLOSED set of click-throughs `browser console-shot` can photograph. A walk is a name a caller picks, the path it
 * opens, the selectors whose union is cut, and the selectors it waits to see before the shutter. The clicks themselves
 * live in the capture spec beside the fixtures they run over (`src/__tests__/e2e/capture/consoleWalks.capture.ts`),
 * which refuses a walk named here with no steps there, and steps there with no row here.
 *
 * Closed rather than a script a caller passes, because the console is served over a throwaway home seeded with the
 * synthetic organisation, and a free-form script is a second browser door. A new walk is a reviewed row and its steps.
 *
 * ## A page walk and a card walk
 *
 * A `page` walk cuts the page's whole `main`, which is right for a picture of a page as it opens. A `card` walk cuts
 * ONE card and nothing around it: what a console change carries when everything else on its page is beside the
 * point, or is a figure the picture must not hold (the Fleet page draws the machine's usage line beside its session
 * cards). So a card walk may never name `main` in its region — {@link consoleWalkProblems} says so, and both the
 * unit lane and the capture spec assert the registry carries no problem.
 *
 * Pure data, no imports, so the CLI's parser and the spec can both read it.
 */

/**
 * Whether a walk cuts its page's whole `main`, or one card and nothing around it.
 * @internal — a field type of {@link ConsoleWalk}.
 */
export type ConsoleWalkScope = "page" | "card";

/** One registered click-through. */
export interface ConsoleWalk {
  /** The name `--walk` takes. */
  readonly name: string;
  /** Whether the cut is the page's `main` or one card, which may never be `main`. */
  readonly scope: ConsoleWalkScope;
  /** One line saying what the click-through proves, for `--help` and the receipt's reader. */
  readonly summary: string;
  /** The path the walk opens, query included. */
  readonly initialPath: string;
  /** The selectors whose union is cut; the union must be smaller than the viewport. */
  readonly region: readonly string[];
  /** The selectors the walk waits to see, each visible, before the shutter fires. */
  readonly witnesses: readonly string[];
}

/** The Fleet page's supervisor session card (`site/components/live/WorkingSessions.tsx`). */
const FLEET_SUPERVISOR_CARD = 'button[data-session-card][data-manager="true"]';

/** The Fleet page's working-sessions card: its "Working now" heading and one row per session. */
const FLEET_WORKING_CARD = "div[data-working-sessions]";

/** The Store page's table list (`site/components/console/StoreTableList.tsx`). */
const STORE_TABLE_LIST = 'nav[aria-label="tables"]';

/** The Store page's search across every table (`site/components/console/StoreSearch.tsx`). */
const STORE_SEARCH = 'section[aria-label="search every table"]';

/** A Queue card's whole private-words list (`site/components/console/PrivateTermsList.tsx`). */
const PRIVATE_TERMS_LIST = "dd[data-private-terms-list]";

/** Every walk `browser console-shot --walk` accepts. */
export const CONSOLE_WALKS: readonly ConsoleWalk[] = [
  {
    initialPath: "/automations?context=work",
    name: "automations-context",
    region: ["main"],
    scope: "page",
    summary: "the Automations page after its context is switched from Work to Slopweaver in the context switcher",
    witnesses: ['[data-context="slopweaver"]', "main"],
  },
  {
    initialPath: "/automations",
    name: "automations-page",
    region: ["main"],
    scope: "page",
    summary: "the Automations page as it opens, every live read settled",
    witnesses: ["main"],
  },
  {
    initialPath: "/alignment",
    name: "alignment-page",
    region: ["main"],
    scope: "page",
    summary: "the Alignment page as it opens, every live read settled",
    witnesses: ["main"],
  },
  {
    initialPath: "/alignment",
    name: "alignment-page-end",
    region: ["main"],
    scope: "page",
    summary: "the Alignment page scrolled to its end, every live read settled",
    witnesses: ["main"],
  },
  {
    initialPath: "/automations",
    name: "automations-page-end",
    region: ["main"],
    scope: "page",
    summary: "the Automations page scrolled to its end, every live read settled",
    witnesses: ["main"],
  },
  {
    initialPath: "/workstreams",
    name: "workstreams-page",
    region: ["main"],
    scope: "page",
    summary: "the Workstreams page as it opens, every live read settled",
    witnesses: ["main"],
  },
  {
    initialPath: "/pull-requests",
    name: "pull-requests-page",
    region: ["main"],
    scope: "page",
    summary: "the Pull requests page as it opens, every live read settled",
    witnesses: ["main"],
  },
  {
    initialPath: "/store",
    name: "store-table",
    region: ["main"],
    scope: "page",
    summary: "the Store page with one seeded table opened: the table list beside its sortable, read-only rows grid",
    // A column's sort button, never `th[aria-sort]`: that attribute is set only once a column is sorted.
    witnesses: [STORE_TABLE_LIST, `${STORE_TABLE_LIST} button[aria-current="true"]`, "main table thead button"],
  },
  {
    initialPath: "/store",
    name: "store-search",
    region: ["main"],
    scope: "page",
    summary: "the Store page after a search of every table, the plain-match hits shown above the table list",
    witnesses: [`${STORE_SEARCH} button[aria-expanded="true"]`, `${STORE_SEARCH} mark`],
  },
  {
    initialPath: "/fleet",
    name: "fleet-supervisor-card",
    region: [FLEET_SUPERVISOR_CARD],
    scope: "card",
    summary: "the Fleet page's supervisor session card alone, over one synthetic supervisor seat",
    witnesses: [FLEET_SUPERVISOR_CARD],
  },
  {
    initialPath: "/fleet",
    name: "fleet-working-now-card",
    region: [FLEET_WORKING_CARD],
    scope: "card",
    summary: "the Fleet page's Working now card alone, holding a synthetic supervisor seat and one synthetic worker",
    witnesses: [FLEET_WORKING_CARD, `${FLEET_WORKING_CARD} h3`],
  },
  {
    initialPath: "/queue?open=ask%3Aprivate-words-list-walk&context=slopweaver",
    name: "private-terms-list-card",
    region: [PRIVATE_TERMS_LIST],
    scope: "card",
    summary: "a Queue ask carrying private-terms:list, its whole synthetic private-words list unfolded",
    witnesses: [`${PRIVATE_TERMS_LIST} details[open] li[data-private-term]`],
  },
];

/**
 * Whether a selector can match a `main` element itself: any alternative of a selector list whose subject — its last
 * compound, after the final descendant or child combinator — is the `main` type, in any case and with any class, id,
 * attribute or pseudo-class after it. `main > div` cuts a div inside `main` and does not; `main, div`, `body > main`
 * and `main:first-of-type` do. Every bracketed attribute is blanked to `[]` before either split, so a comma or space
 * inside a quoted attribute value (`main[data-label="wide card"]`) never moves the subject.
 *
 * @param selector one region selector, as a walk registers it
 * @returns true when the cut could be the page's whole `main`
 */
function selectorMatchesMain({ selector }: { selector: string }): boolean {
  return selector
    .replaceAll(/\[[^\]]*\]/gu, "[]")
    .split(",")
    .some((alternative) => {
      const compounds = alternative.trim().split(/[\s>+~]+/u);
      const subject = compounds.at(-1)!;
      const typeName = subject.split(/[.#:[]/u)[0]!;
      return typeName.toLowerCase() === "main";
    });
}

/**
 * What is wrong with a set of walks, one line per problem: a name registered twice, a path that is not absolute, an
 * empty region, or a card walk whose region names `main` — which would photograph the whole page a card walk exists
 * to keep out of frame.
 *
 * @param walks the walks to check, the registry itself or a candidate
 * @returns one line per problem, empty when there is none
 */
export function consoleWalkProblems({ walks }: { walks: readonly ConsoleWalk[] }): readonly string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const walk of walks) {
    if (seen.has(walk.name)) {
      problems.push(`walk ${walk.name} is registered twice`);
    }
    seen.add(walk.name);
    if (!walk.initialPath.startsWith("/")) {
      problems.push(`walk ${walk.name} opens ${walk.initialPath}, which is not an absolute path`);
    }
    if (walk.region.length === 0) {
      problems.push(`walk ${walk.name} cuts no region`);
    }
    if (walk.scope === "card" && walk.region.some((selector) => selectorMatchesMain({ selector }))) {
      problems.push(`card walk ${walk.name} names main in its region, so it would cut the whole page, not one card`);
    }
  }
  return problems;
}

/**
 * The walk registered under a name, or `undefined` when none is.
 *
 * @param name the name `--walk` was given
 * @returns the walk
 */
export function consoleWalkNamed({ name }: { name: string }): ConsoleWalk | undefined {
  return CONSOLE_WALKS.find((walk) => walk.name === name);
}
