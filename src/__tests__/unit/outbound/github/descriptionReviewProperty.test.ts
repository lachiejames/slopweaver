/*
 * What the description review's property and packet README ask of a reviewer: every violation, then the evidence
 * ledger in the shape the packet's schema binds, and the rule files the five questions are judged against.
 */
import { describe, expect, it } from "vitest";

import {
  DESCRIPTION_REVIEW_EVERY_VIOLATION,
  DESCRIPTION_REVIEW_PACKET_README,
  DESCRIPTION_REVIEW_PROPERTY,
  DESCRIPTION_RULE_FILES,
  OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY,
  PER_CHECK_LEDGER_RULE,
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

  it("sits in the packet README after the five questions, not in place of them", () => {
    const fifth = DESCRIPTION_REVIEW_PACKET_README.indexOf("5. Does it break a written ruling in `rules/`?");
    const owed = DESCRIPTION_REVIEW_PACKET_README.indexOf(`${DESCRIPTION_REVIEW_EVERY_VIOLATION}.`);
    expect(fifth).toBeGreaterThan(0);
    expect(owed).toBeGreaterThan(fifth);
    expect(DESCRIPTION_REVIEW_PACKET_README).toContain("A single failure is BROKEN");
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
