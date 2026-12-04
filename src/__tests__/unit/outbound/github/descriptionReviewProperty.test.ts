/*
 * What the description review's property and packet README ask of a reviewer: every violation, then the evidence
 * ledger in the shape the packet's schema binds, the rule files the questions are judged against, and the rulings
 * check 6 holds.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { SIX_CHECK_CARRY_DEPENDENCIES } from "../../../../outbound/github/descriptionReviewCarryDependencies.js";
import {
  DESCRIPTION_REVIEW_PACKET_README,
  PLACEMENT_RULINGS,
  perSentenceRulingsSection,
  placementRulingsSection,
} from "../../../../outbound/github/descriptionReviewPacketReadme.js";
import {
  DESCRIPTION_REVIEW_EVERY_VIOLATION,
  DESCRIPTION_REVIEW_PROPERTY,
  DESCRIPTION_RULE_FILES,
  EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY,
  OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY,
  PER_CHECK_LEDGER_RULE,
  SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY,
  SENTENCE_AUDIT_LEDGER_RULE,
  SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY,
  SIX_CHECK_EVERY_VIOLATION,
  SIX_CHECK_LEDGER_RULE,
  UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY,
  UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY,
  UNIT_VERDICT_LEDGER_RULE,
} from "../../../../outbound/github/descriptionReviewTypes.js";

describe("what a BROKEN description review owes", () => {
  it("asks for every violation, numbered, in both fields, each with its line and the check it breaks", () => {
    expect(DESCRIPTION_REVIEW_EVERY_VIOLATION).toContain("never stop at the first violation");
    expect(DESCRIPTION_REVIEW_EVERY_VIOLATION).toContain(
      "lists EVERY violation found, numbered, in both evidence and counterexample",
    );
    expect(DESCRIPTION_REVIEW_EVERY_VIOLATION).toContain("the check or rules/ ruling it breaks");
  });

  it("closes the property the reviewer answers with every violation, then the evidence ledger", () => {
    expect(
      UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY.endsWith(`For this property: ${DESCRIPTION_REVIEW_EVERY_VIOLATION}`),
    ).toBe(true);
    expect(DESCRIPTION_REVIEW_PROPERTY).toBe(`${UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY}. ${PER_CHECK_LEDGER_RULE}`);
    expect(UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY).toBe(
      `${UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY}. ${UNIT_VERDICT_LEDGER_RULE}`,
    );
  });

  it("qualifies schema 7's check 3 with the pull request's own repository, and leaves the schema-4 to 6 text unqualified", () => {
    const unqualified = "nothing in the text or an image identifies a person, an account, this machine or a secret";
    const exemption =
      ", except that naming the pull request's own repository, its owner or its name, as README.md names them, is expected" +
      " where it refers to that repository or its owner, and the same string naming another account still fails";
    expect([
      UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY.split(unqualified).length,
      UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY.includes(exemption),
      DESCRIPTION_REVIEW_PROPERTY.includes(exemption),
      OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY.includes(`${unqualified}${exemption}`),
    ]).toEqual([2, false, false, true]);
    expect(OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY).toBe(
      `${UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY.replace(unqualified, `${unqualified}${exemption}`)}. ${PER_CHECK_LEDGER_RULE}`,
    );
  });

  it("keeps every property an earlier packet schema binds byte for byte, so a packet already prepared still records", () => {
    const digest = ({ text }: { text: string }): string => createHash("sha256").update(text).digest("hex");
    expect({
      ownRepository: digest({ text: OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY }),
      perCheck: digest({ text: DESCRIPTION_REVIEW_PROPERTY }),
      sixCheck: digest({ text: SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY }),
      unitFree: digest({ text: UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY }),
      unitVerdict: digest({ text: UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY }),
    }).toStrictEqual({
      ownRepository: "ede0242468627c3afffcd17d4248ab17339035bcd8e97693b48595e540e0b321",
      perCheck: "eb7f03f7202348c83dab7931d4ee4e707229d78e4df63fe1eba85da069f2307c",
      sixCheck: "f53f5ed8ac71a70735975b4d04f1851ec61326b7f51b921776c7fa40b4c5d48b",
      unitFree: "47fa7240cdc985d546710756d81f97d671aaf563965fcbf180b50de4449a97e0",
      unitVerdict: "81cbedc68e8c94d0f4572a7140dcc523af2242fa0d3bd40fe4fe9cf26fbdde44",
    });
  });

  it("sits in the packet README after the six questions, not in place of them", () => {
    const sixth = DESCRIPTION_REVIEW_PACKET_README.indexOf(
      "6. Does a unit break a ruling about its place in the description or its relation to another unit?",
    );
    const owed = DESCRIPTION_REVIEW_PACKET_README.indexOf(`${SIX_CHECK_EVERY_VIOLATION}.`);
    expect(sixth).toBeGreaterThan(0);
    expect(owed).toBeGreaterThan(sixth);
    expect(DESCRIPTION_REVIEW_PACKET_README).toContain("Answer all six over the whole description");
    expect(DESCRIPTION_REVIEW_PACKET_README).toContain("5. Do a unit's own words break a written ruling in `rules/`?");
    expect(DESCRIPTION_REVIEW_PACKET_README).toContain(`${SENTENCE_AUDIT_LEDGER_RULE}.`);
    expect(DESCRIPTION_REVIEW_PACKET_README.includes(SIX_CHECK_LEDGER_RULE)).toBe(false);
  });
});

describe("the sentence-audit property a schema-10 packet binds", () => {
  it("is schema 9's property with its ledger rule widened to a line per listed sentence", () => {
    expect([
      EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY.split(SIX_CHECK_LEDGER_RULE).length,
      SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY.includes(SIX_CHECK_LEDGER_RULE),
    ]).toEqual([2, false]);
    expect(SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY).toBe(
      EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY.replace(
        SIX_CHECK_LEDGER_RULE,
        SENTENCE_AUDIT_LEDGER_RULE,
      ),
    );
  });

  it("asks a facts count and four rulings of each sentence, and names where each ruling's break is filed", () => {
    expect([
      SENTENCE_AUDIT_LEDGER_RULE.includes("`<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok`"),
      SENTENCE_AUDIT_LEDGER_RULE.includes(
        "`<unit id>#<n> facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok`",
      ),
      SENTENCE_AUDIT_LEDGER_RULE.includes("one-fact is broken exactly when facts is above 1"),
      SENTENCE_AUDIT_LEDGER_RULE.includes(
        "a broken one-fact breaks its unit's check 5, and a broken mechanism-last, taxonomy or arithmetic its unit's check 6",
      ),
    ]).toEqual([true, true, true, true]);
  });
});

describe("the per-sentence rulings section", () => {
  it("quotes each ruling word for word from composing-a-body.md, with its key and check", () => {
    const flat = readFileSync(
      new URL("../../../../../skills/github/reference/composing-a-body.md", import.meta.url),
      "utf8",
    )
      .replace(/\*\*/gu, "")
      .replace(/\s+/gu, " ");
    const section = perSentenceRulingsSection();
    const quoted = section.flatMap((line) => [...line.matchAll(/^- `([a-z-]+)`, "([^"]+)", check ([56])\./gu)]);
    expect(quoted.map((match) => [match[1], match[3]])).toEqual([
      ["one-fact", "5"],
      ["mechanism-last", "6"],
      ["taxonomy", "6"],
      ["arithmetic", "6"],
    ]);
    expect(quoted.filter((match) => !flat.includes(match[2]!))).toEqual([]);
  });

  it("states the fact-counting test with a two-fact, a one-fact and a zero-fact example", () => {
    const text = perSentenceRulingsSection().join(" ").replace(/\s+/gu, " ");
    expect(text).toContain('"The verb reports the hold and is never retried" is two facts');
    expect(text).toContain('"it refuses a, b and c" is one, a list under one verb');
    expect(text).toContain(
      "above 1 is broken. A fragment that claims nothing, such as a label, is `facts:0`, which passes.",
    );
  });
});

describe("the six-check property a schema-8 packet binds", () => {
  it("is schema 7's property with the rules check split in two and six checks counted, then the six-check ledger", () => {
    const one = "and no ruling in rules/ is broken";
    const two =
      "no ruling in rules/ is broken by a unit's own words; and no ruling in rules/ about a unit's place in the " +
      "description or its relation to another unit is broken, README.md listing word for word which rulings those are";
    const schema7Questions = OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY.slice(0, -`. ${PER_CHECK_LEDGER_RULE}`.length);
    expect([
      schema7Questions.split(one).length,
      schema7Questions.split("all five checks").length,
      SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY.includes("five"),
    ]).toEqual([2, 3, false]);
    expect(SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY).toBe(
      `${schema7Questions.replaceAll("all five checks", "all six checks").replace(one, two)}. ${SIX_CHECK_LEDGER_RULE}`,
    );
  });

  it("asks for six statuses in order, and files a ruling by lookup", () => {
    expect([
      SIX_CHECK_LEDGER_RULE.includes("`<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok`"),
      SIX_CHECK_LEDGER_RULE.includes(
        "A ruling README.md lists for check 6 is broken under 6 and every other ruling in rules/ under 5",
      ),
      SIX_CHECK_EVERY_VIOLATION.includes("all six checks"),
    ]).toEqual([true, true, true]);
  });

  it("names what each check must share with a source before it carries, check 3 never carrying", () => {
    expect(SIX_CHECK_CARRY_DEPENDENCIES).toStrictEqual([
      "same-evidence-description",
      "same-evidence-unit",
      "always-fresh",
      "same-evidence-description",
      "same-rules-unit",
      "same-rules-description",
    ]);
  });
});

describe("the exact-address property a schema-9 packet binds", () => {
  const unqualified = "nothing in the text or an image identifies a person, an account, this machine or a secret";
  const bareHalves =
    ", except that naming the pull request's own repository, its owner or its name, as README.md names them, is expected" +
    " where it refers to that repository or its owner, and the same string naming another account still fails";
  const exactAddress =
    ", except that naming the pull request's own repository by the exact owner/name address README.md names, in that " +
    "case and with an edge README.md lists on each side, is expected, a link carrying that exact address included; " +
    "its owner and its name are covered only as the two halves of that address, and either one standing alone, or " +
    "the address with any other edge, is judged like any other string";

  it("is schema 8's property with check 3 expecting only the exact address, the bare owner and name no longer promised", () => {
    expect([
      SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY.split(`${unqualified}${bareHalves}`).length,
      EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY.includes(bareHalves),
      EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY.split(`${unqualified}${exactAddress}`).length,
    ]).toEqual([2, false, 2]);
    expect(EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY).toBe(
      SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY.replace(bareHalves, exactAddress),
    );
  });

  it("is pinned byte for byte, so a schema-9 packet prepared today still records after any later schema", () => {
    expect(createHash("sha256").update(EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY).digest("hex")).toBe(
      "26b8d3021e04e7876052333a4ec8cf16662ee56338862879c267285c47f38e9d",
    );
  });
});

describe("the rulings check 6 holds", () => {
  it("quotes each one word for word from a rule file the packet carries", () => {
    const flat = ({ path }: { path: string }): string =>
      readFileSync(new URL(`../../../../../${path}`, import.meta.url), "utf8")
        .replace(/\*\*/gu, "")
        .replace(/\s+/gu, " ");
    expect(PLACEMENT_RULINGS.length).toBeGreaterThan(0);
    expect(PLACEMENT_RULINGS.filter((ruling) => !DESCRIPTION_RULE_FILES.includes(ruling.file))).toEqual([]);
    expect(PLACEMENT_RULINGS.filter((ruling) => !flat({ path: ruling.file }).includes(ruling.words))).toEqual([]);
  });

  it("lists each quote under its rule file's name in the README section, and names check 5 as the rest", () => {
    const section = placementRulingsSection();
    expect(section.slice(0, 2)).toEqual(["## Which rulings are check 6", ""]);
    expect(section.filter((line) => line.startsWith('  - "')).length).toBe(PLACEMENT_RULINGS.length);
    expect(section).toContain("- `composing-a-body.md`");
    expect(section).toContain('  - "Never make the owner do arithmetic"');
    expect(section.join(" ")).toContain("A unit that breaks any other ruling in `rules/` breaks check 5");
  });

  it("leaves the explainer's opening ruling, judged on a unit's own words, to check 5", () => {
    const words = new Set(PLACEMENT_RULINGS.map((ruling) => ruling.words));
    expect([
      words.has("Its first sentence names what broke and for whom"),
      words.has("The one number that sells it goes first"),
      words.has("The fact that most changes a reviewer's verdict goes in the FIRST sentence"),
      words.has("At most 70 words, and the first thing a reviewer reads after the badges"),
      words.has("A mechanism comes last, if at all"),
    ]).toStrictEqual([false, false, false, true, true]);
  });

  it("carries the badge rule file, so a derived phrase is read by its meaning and its field is still judged", () => {
    expect(DESCRIPTION_RULE_FILES.filter((file) => file.endsWith("/pr-badges.md"))).toStrictEqual([
      "skills/github/reference/pr-badges.md",
    ]);
    expect(DESCRIPTION_REVIEW_PACKET_README).toContain("judge the field behind it, not the template's wording");
    expect(DESCRIPTION_REVIEW_PACKET_README).toContain(
      "`Who ran it isn't recorded.` is the honest answer when nothing records who ran it, never an attribution failure.",
    );
  });

  it("keeps whether a capture should have been gathered off the description, judging a reason on truth", () => {
    expect(DESCRIPTION_REVIEW_PACKET_README).toContain(
      "Whether more proof should have been gathered is the landing grade's question, kept off the description",
    );
    expect(DESCRIPTION_REVIEW_PACKET_README).toContain(
      "judged only on whether it is true of `change/` and `evidence/`",
    );
    expect(DESCRIPTION_REVIEW_PACKET_README).toContain("`evidence/01-fleet-finding.json`");
  });
});
