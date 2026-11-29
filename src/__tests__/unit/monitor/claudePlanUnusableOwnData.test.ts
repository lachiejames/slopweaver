import { describe, expect, it } from "vitest";
import { postingRefusal } from "../../../hand/posting.js";
import { postingOrRowRefusal } from "../../../hand/postingChecks.js";
import { unwrap } from "../../../lib/result.js";
import { buildArrival } from "../../../monitor/card.js";
import { evaluateClaudePlanUnusable } from "../../../monitor/claudePlanUnusable.js";
import { CLAUDE_PLAN_UNUSABLE } from "../../../monitor/claudePlanUnusableDefinition.js";
import type { MonitorSubject } from "../../../monitor/types.js";

import { EMAIL, NONE, PLAN_TWO_SUBJECT, plan, record, SHUT } from "./claudePlanFixture.js";
import { firing } from "./readings.js";

describe("the claude-plan-unusable card, when the plan's own data reads as words dictated for the owner to type or say", () => {
  // Bound by name, never built here: a case moved from `./claudePlanUnusable.test.ts` is credited back only when
  // nothing beside it runs code at load (`src/devLint/testCaseRegistration.ts`).
  const definition = CLAUDE_PLAN_UNUSABLE;
  const subject = PLAN_TWO_SUBJECT;
  /** The fixed words the monitor declares for one subject's card, as the pass hands them to the register. */
  const authored = ({ shown }: { shown: MonitorSubject }) => definition.authoredSignInText!({ subject: shown });
  const FAMILIES = ["STORE_NOT_READY", "SETUP_TOKEN_REJECTED", "USAGE_SHAPE_CHANGED"] as const;
  const DATA_FREE = [
    "Paste the copied command into your terminal, so the Claude account this card names works again",
    "Ask on this card for a new setup token for the Claude account this card names, so the plan works again",
    "Ask on this card for a usage reader fix for the Claude account this card names, so the plan works again",
  ];

  /** Every fault family's card for one plan, each with the register's check over it. */
  function cards({
    base,
    plans,
  }: {
    base: MonitorSubject;
    plans: readonly { alias: string; email: string | undefined }[];
  }) {
    return FAMILIES.map((claudeFault) => {
      const shown = { ...base, claudeFault };
      const arrival = buildArrival({
        address: { consoleBase: "http://localhost:3000", occurrence: 1 },
        definition,
        nowIso: "2026-11-04T01:00:00.000Z",
        postedBy: "supervisor",
        subject: shown,
      });
      const step = unwrap(arrival);
      const row = postingOrRowRefusal({ authoredSignInText: authored({ shown }), plans, rows: [], step, unparsed: [] });
      return [step.what, postingRefusal({ step }), row.isOk()];
    });
  }

  /** The one subject a register plan's signed-out record fires. */
  function firedFor({ over }: { over: Parameters<typeof plan>[0] }): MonitorSubject {
    return firing({
      reading: evaluateClaudePlanUnusable({ closedByOwner: NONE, openKeys: SHUT, plans: [plan(over)] }),
    }).subjects[0]!;
  }

  it("drops the alias and keeps the address when only the alias trips the rule", () => {
    // Synthetic: the register admits only lowercase letters, digits and hyphens in an alias (`src/plans/alias.ts`).
    const alias = 'say "hi"';
    expect(cards({ base: { ...subject, id: alias }, plans: [{ alias, email: EMAIL }] })).toEqual([
      [`Sign in as ${EMAIL} on Claude — paste the copied command into your terminal`, undefined, true],
      [`Ask on this card for a new setup token for ${EMAIL} on Claude, so the plan works again`, undefined, true],
      [`Ask on this card for a usage reader fix for ${EMAIL} on Claude, so the plan works again`, undefined, true],
    ]);
  });

  it("names no plan data when the cached address itself trips the rule, and still posts", () => {
    const email = 'owner say "x"@example.com';
    const base = firedFor({ over: { email } });
    expect(cards({ base, plans: [{ alias: "plan-two", email }] })).toEqual(
      DATA_FREE.map((what) => [what, undefined, true]),
    );
  });

  it("words the data-free sign-in so no word of it is read as a registered alias wanting its address", () => {
    // Codex's counterexample: "Sign in to the Claude account …" read the word `account` as this plan's alias, and
    // the address it asked for is the one that tripped the dictated-words rule.
    const email = 'owner say "x"@example.com';
    const base = firedFor({ over: { alias: "account", email, record: record({ alias: "account" }) } });
    expect(cards({ base, plans: [{ alias: "account", email }] })).toEqual(
      DATA_FREE.map((what) => [what, undefined, true]),
    );
  });

  it("names no plan data when a row with no address has a store that trips the rule, and still posts", () => {
    // Short enough that every family's sentence keeps it whole: a longer store fitted to a repair card's room is cut
    // before its quote, and that cut name posts.
    const storeDir = '/srv/type "x"';
    const base = firedFor({ over: { email: undefined, record: record({ storeDir }), storeDir } });
    expect(cards({ base, plans: [{ alias: "plan-two", email: undefined }] })).toEqual(
      DATA_FREE.map((what) => [what, undefined, true]),
    );
  });

  it("posts every card while another registered plan's alias is a word of the card's own fixed sentences", () => {
    // Synthetic aliases the register admits (`src/plans/alias.ts`), each a word of the monitor's static `where`, a
    // sentence `planSignInGap` reads as a sign-in, and of a repair card's `what`. The other plan's address is never
    // on this card, so a sign-in check reading that word as its alias would refuse the faulted plan's card.
    const aliases = ["card", "terminal", "probe", "queue", "repair"];
    const posted = aliases.map((alias) => [
      alias,
      cards({
        base: subject,
        plans: [
          { alias: "plan-two", email: EMAIL },
          { alias, email: "other-owner@example.com" },
        ],
      }).map(([, , row]) => row),
    ]);
    expect(posted).toEqual(aliases.map((alias) => [alias, [true, true, true]]));
  });

  it("still refuses a sign-in card that names a plan by its alias without that plan's address", () => {
    // The faulted plan's own alias is `card`, said in the sign-in `what` beside the fixed `where`'s two: with the
    // `where` cut out, the `what` still names that plan, and the register's address for it is absent. The repair
    // families' `what` is no sign-in sentence, so only the fixed `where` is read there, and they post.
    const base = { ...subject, id: "card" };
    expect(
      cards({ base, plans: [{ alias: "card", email: "other-owner@example.com" }] }).map(([what, , row]) => [what, row]),
    ).toEqual([
      [`Sign in as ${EMAIL} on Claude (card) — paste the copied command into your terminal`, false],
      [`Ask on this card for a new setup token for ${EMAIL} on Claude (card), so the plan works again`, true],
      [`Ask on this card for a usage reader fix for ${EMAIL} on Claude (card), so the plan works again`, true],
    ]);
  });

  it("posts every card while another plan's alias spans the seam between two of the card's fixed fragments", () => {
    // A store-named sign-in opens "Sign in to the Claude store", and a synthetic alias `to-the` is said across the
    // seam of "Sign in to " and "the Claude store ", which neither fragment says alone.
    const base = firedFor({ over: { email: undefined } });
    expect(
      cards({
        base,
        plans: [
          { alias: "plan-two", email: undefined },
          { alias: "to-the", email: "other-owner@example.com" },
        ],
      }).map(([, , row]) => row),
    ).toEqual([true, true, true]);
  });

  it("declares only fixed words, the same whatever the plan's alias, address or store", () => {
    // Two plans whose alias, address and store all differ: a fragment built from any of them would differ between
    // the two, and could hide a real naming of a plan.
    const storeDir = "/srv/plan-nine";
    const other = firedFor({
      over: {
        alias: "plan-nine",
        email: "zed-owner@example.com",
        record: record({ alias: "plan-nine", storeDir }),
        storeDir,
      },
    });
    const fragments = ({ base }: { base: MonitorSubject }) =>
      [...FAMILIES, undefined].map((claudeFault) => authored({ shown: { ...base, claudeFault } }));
    const where = definition.where!;
    const close = " — paste the copied command into your terminal";
    expect([fragments({ base: subject }), fragments({ base: other })]).toEqual([
      [[where, "Sign in as ", " on Claude", close], [where], [where], [where, "Sign in as ", " on Claude", close]],
      [[where, "Sign in as ", " on Claude", close], [where], [where], [where, "Sign in as ", " on Claude", close]],
    ]);
    const storeNamed = [where, "Sign in to ", "the Claude store ", close];
    expect([
      authored({ shown: { ...subject, email: undefined } }),
      authored({ shown: { ...other, email: undefined } }),
    ]).toEqual([storeNamed, storeNamed]);
  });

  it("keeps the plan's name whole when nothing in it trips the rule", () => {
    expect(cards({ base: subject, plans: [{ alias: "plan-two", email: EMAIL }] }).map(([what]) => what)).toEqual([
      `Sign in as ${EMAIL} on Claude (plan-two) — paste the copied command into your terminal`,
      `Ask on this card for a new setup token for ${EMAIL} on Claude, so the plan works again`,
      `Ask on this card for a usage reader fix for ${EMAIL} on Claude, so the plan works again`,
    ]);
  });
});
