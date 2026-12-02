/**
 * The packet README a description reviewer reads: the base README, the rulings check 6 holds, the section naming the
 * pull request's own repository, the section naming which tree `rules/` came from, then the closed section when `github attach upload` is not permitted, so the reviewer never asks the author
 * for a picture that cannot be supplied.
 */
import { describe, expect, it } from "vitest";

import {
  ATTACH_UPLOAD_CLOSED_SECTION,
  DESCRIPTION_REVIEW_PACKET_README,
  descriptionReviewPacketReadme,
  placementRulingsSection,
  pullRequestRepositorySection,
  rulesProvenanceSection,
} from "../../../../outbound/github/descriptionReviewPacketReadme.js";

const REPOSITORY = "acme/widgets";
const INSTALLED = { kind: "installed" } as const;
const HEAD_SHA = "0123456789abcdef0123456789abcdef01234567";
const HEAD = { headRef: "feature/rule`edit", headSha: HEAD_SHA, kind: "head" } as const;

describe("descriptionReviewPacketReadme", () => {
  it("is the base README, the check-6 rulings, the repository section, then the provenance section when attach upload is permitted", () => {
    expect(
      descriptionReviewPacketReadme({ attachUploadPermitted: true, repository: REPOSITORY, rulesOrigin: INSTALLED }),
    ).toBe(
      [
        DESCRIPTION_REVIEW_PACKET_README,
        ...placementRulingsSection(),
        ...pullRequestRepositorySection({ repository: REPOSITORY }),
        ...rulesProvenanceSection({ rulesOrigin: INSTALLED }),
      ].join("\n"),
    );
  });

  it("appends the closed section after the provenance section when attach upload is not permitted", () => {
    const readme = descriptionReviewPacketReadme({
      attachUploadPermitted: false,
      repository: REPOSITORY,
      rulesOrigin: HEAD,
    });
    const opening = [
      DESCRIPTION_REVIEW_PACKET_README,
      ...placementRulingsSection(),
      ...pullRequestRepositorySection({ repository: REPOSITORY }),
      ...rulesProvenanceSection({ rulesOrigin: HEAD }),
    ].join("\n");
    expect([readme.startsWith(opening), readme.slice(opening.length)]).toEqual([
      true,
      `\n${ATTACH_UPLOAD_CLOSED_SECTION.join("\n")}`,
    ]);
  });

  it("calls a local picture honest, forbids asking for one, and excuses no other claim", () => {
    const section = ATTACH_UPLOAD_CLOSED_SECTION.join(" ");
    expect([
      section.includes("Proof that says its picture stays local is an honest reading"),
      section.includes("Never ask the author to attach, upload or embed a picture"),
      section.includes("Every other claim is still judged on the text and the change set"),
      section.includes("unit tests"),
    ]).toEqual([true, true, true, false]);
  });
});

describe("pullRequestRepositorySection", () => {
  it("names the address, its owner and its name as expected under check 3, and keeps check 3 for everything else", () => {
    expect(pullRequestRepositorySection({ repository: REPOSITORY })).toEqual([
      "## The pull request's own repository",
      "",
      "This pull request is raised against `acme/widgets`. Naming `acme/widgets`, its owner `acme` or its",
      "name `widgets` in the title, body, comments or images is expected where it refers to this repository or its",
      "owner, and is never a check 3 failure. That holds when `acme/widgets` is itself a fork. The same string naming",
      "another account still fails check 3. No other repository is covered, the one it was forked from or a head fork",
      "included. Every other person, account, machine or secret still fails check 3.",
      "",
    ]);
  });

  it("exempts the repository's name only as this repository, so for acme/bob a body line 'Reviewed by @bob' still fails", () => {
    const text = pullRequestRepositorySection({ repository: "acme/bob" }).join(" ");
    expect([
      text.includes(
        "its name `bob` in the title, body, comments or images is expected where it refers to this repository or its owner",
      ),
      text.includes("The same string naming another account still fails check 3."),
      text.includes("expected, and is never a check 3 failure"),
    ]).toEqual([true, true, false]);
  });

  it("derives every name from the repository it is given, so a fork's own address is the one named", () => {
    const section = pullRequestRepositorySection({ repository: "forker/gadgets" }).join("\n");
    expect([
      section.includes("raised against `forker/gadgets`"),
      section.includes("its owner `forker`"),
      section.includes("name `gadgets`"),
      section.includes("when `forker/gadgets` is itself a fork"),
      section.includes("acme"),
    ]).toEqual([true, true, true, true, false]);
  });
});

describe("rulesProvenanceSection", () => {
  it("names the head under review and binds the bytes by rulesSha256, naming neither its ref nor its commit", () => {
    expect(rulesProvenanceSection({ rulesOrigin: HEAD })).toEqual([
      "## Where `rules/` came from",
      "",
      "`rules/` was read from the head under review, so a rule the change set edits is judged as edited.",
      "The receipt manifest binds the exact rule bytes as `rulesSha256`.",
      "",
    ]);
  });

  it("renders the same lines for two heads differing in both ref and commit, so a rebase cannot move the README", () => {
    const rebased = {
      headRef: "fedcba9876543210fedcba9876543210fedcba98",
      headSha: "fedcba9876543210fedcba9876543210fedcba98",
      kind: "head",
    } as const;
    expect(rulesProvenanceSection({ rulesOrigin: rebased })).toEqual(rulesProvenanceSection({ rulesOrigin: HEAD }));
  });

  it("names the installed tree without any local path", () => {
    expect(rulesProvenanceSection({ rulesOrigin: INSTALLED })).toEqual([
      "## Where `rules/` came from",
      "",
      "`rules/` was read from the installed tree of the CLI that prepared this packet, because the repository under review does not carry them.",
      "The receipt manifest binds the exact rule bytes as `rulesSha256`.",
      "",
    ]);
  });
});
