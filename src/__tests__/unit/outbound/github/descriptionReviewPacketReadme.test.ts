/**
 * The packet README a description reviewer reads: the base README, the rulings check 6 holds, the four per-sentence
 * rulings, the section naming the
 * pull request's own repository, the section naming which tree `rules/` came from, then the closed section when `github attach upload` is not permitted, so the reviewer never asks the author
 * for a picture that cannot be supplied.
 */
import { describe, expect, it } from "vitest";

import { ownAddressRanges } from "../../../../hygiene/ownRepository.js";
import {
  ATTACH_UPLOAD_CLOSED_SECTION,
  DESCRIPTION_REVIEW_PACKET_README,
  descriptionReviewPacketReadme,
  perSentenceRulingsSection,
  placementRulingsSection,
  pullRequestRepositorySection,
  rulesProvenanceSection,
} from "../../../../outbound/github/descriptionReviewPacketReadme.js";

const REPOSITORY = "acme/widgets";
const INSTALLED = { kind: "installed" } as const;
const HEAD_SHA = "0123456789abcdef0123456789abcdef01234567";
const HEAD = { headRef: "feature/rule`edit", headSha: HEAD_SHA, kind: "head" } as const;

describe("descriptionReviewPacketReadme", () => {
  it("is the base README, the check-6 rulings, the per-sentence rulings, the repository section, then the provenance section when attach upload is permitted", () => {
    expect(
      descriptionReviewPacketReadme({ attachUploadPermitted: true, repository: REPOSITORY, rulesOrigin: INSTALLED }),
    ).toBe(
      [
        DESCRIPTION_REVIEW_PACKET_README,
        ...placementRulingsSection(),
        ...perSentenceRulingsSection(),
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
      ...perSentenceRulingsSection(),
      ...pullRequestRepositorySection({ repository: REPOSITORY }),
      ...rulesProvenanceSection({ rulesOrigin: HEAD }),
    ].join("\n");
    expect([readme.startsWith(opening), readme.slice(opening.length)]).toEqual([
      true,
      `\n${ATTACH_UPLOAD_CLOSED_SECTION.join("\n")}`,
    ]);
  });

  it("calls a local picture honest but not a filled slot, names the quote fill, forbids asking for a picture", () => {
    const section = ATTACH_UPLOAD_CLOSED_SECTION.join(" ");
    expect([
      section.includes("Proof that says its picture stays local is an honest reading"),
      section.includes("it does not fill its proof slot: a reason slot never lands"),
      section.includes("a `quote` slot of the run's own terminal or journal output, run on a scratch home"),
      section.includes("Never ask the author to attach, upload or embed a picture"),
      section.includes("Every other claim is still judged on the text and the change set"),
      section.includes("unit tests"),
    ]).toEqual([true, true, true, true, true, false]);
  });
});

describe("pullRequestRepositorySection", () => {
  it("names only the exact address as expected under check 3, and keeps check 3 for everything else", () => {
    expect(pullRequestRepositorySection({ repository: REPOSITORY })).toEqual([
      "## The pull request's own repository",
      "",
      "This pull request is raised against `acme/widgets`. Naming that exact address, `acme/widgets`, in the title,",
      "body, comments or images is expected, a link carrying that exact address included, and is never a check 3",
      "failure, when it is written in exactly that case with an edge the write gate admits on each side. In the exact",
      "bytes the write sends (description/title.txt, description/body.md and each comment's body), the address starts a",
      "line or follows a space, `(`, `<`, `[`, a straight quote, a backtick or a `github.com/` link prefix, and it ends",
      "a line or comes before a space, `)`, `>`, `]`, a straight quote, a backtick, `/`, `#`, `@`, `,`, `;`, `:`, `?` or",
      "`!`. With any other edge it is a different string, judged under check 3 like any other: a full stop straight",
      "after it, as at the end of a sentence, or an HTML tag around it, as in `<code>acme/widgets</code>`, is not forgiven",
      "by the write gate. That holds when `acme/widgets` is itself a fork. No other repository is covered, the one it",
      "was forked from or a head fork included.",
      "",
      "Standing alone, the owner `acme` is an account, judged under check 3 like any other string. The name",
      "`widgets` standing alone is judged by what it names. Used as the name of the software this repository builds, it",
      "names software, not a person, an account, this machine or a secret, and passes check 3: the product named in",
      "prose, its command-line binary, and a command line or code span starting with it, a `Source:` or `Re-run` line",
      "included. Used for a person, an organisation, an account or a machine, it is judged under check 3 like any other",
      "string. Whether a word is on this installation's private list is the write gate's question, never check 3's: the",
      "list is not in this packet, and the gate holds a match for its own review where the list records what the word",
      "means, and refuses it otherwise. Every other person, account, machine or secret still fails check 3.",
      "",
    ]);
  });

  // The section promises the address only between the edges it lists, so each edge it names must be one the write
  // gate forgives, and each spelling it calls unforgiven must be one the gate does not forgive.
  it("lists only edges the write gate forgives, and names as unforgiven only spellings the gate does not forgive", () => {
    const forgiven = ({ content }: { content: string }): boolean =>
      ownAddressRanges({ content, ownRepository: REPOSITORY }).length === 1;
    const promised = [
      "acme/widgets",
      "see acme/widgets here",
      "(acme/widgets)",
      "<acme/widgets>",
      "[acme/widgets]",
      '"acme/widgets"',
      "'acme/widgets'",
      "`acme/widgets`",
      "https://github.com/acme/widgets/pull/1",
      "github.com/acme/widgets#readme",
      "acme/widgets@main",
      "acme/widgets, then",
      "acme/widgets; then",
      "acme/widgets: then",
      "acme/widgets?",
      "acme/widgets!",
    ];
    const unforgiven = ["Updated acme/widgets.", "<code>acme/widgets</code>", "Acme/Widgets", "**acme/widgets**"];
    expect([
      promised.filter((content) => !forgiven({ content })),
      unforgiven.filter((content) => forgiven({ content })),
    ]).toStrictEqual([[], []]);
  });

  it("keeps the bare owner an account, and passes the bare name only where it names the software", () => {
    const text = pullRequestRepositorySection({ repository: REPOSITORY }).join(" ");
    expect([
      text.includes("the owner `acme` is an account, judged under check 3 like any other string"),
      text.includes("`widgets` standing alone is judged by what it names"),
      text.includes("Used as the name of the software this repository builds, it names software"),
      text.includes("a command line or code span starting with it, a `Source:` or `Re-run` line included"),
      text.includes("Used for a person, an organisation, an account or a machine, it is judged under check 3"),
      text.includes("`acme` standing alone is judged by what it names"),
      text.includes("`acme` passes"),
    ]).toEqual([true, true, true, true, true, false, false]);
  });

  it("leaves the private list to the write gate, promising neither a send nor that the list is in the packet", () => {
    const text = pullRequestRepositorySection({ repository: REPOSITORY }).join(" ");
    expect([
      text.includes("the write gate's question, never check 3's"),
      text.includes("the list is not in this packet"),
      text.includes(
        "holds a match for its own review where the list records what the word means, and refuses it otherwise",
      ),
      text.includes("always sends"),
    ]).toEqual([true, true, true, false]);
  });

  it("derives the address and its halves from the repository it is given, so a fork's own are the ones named", () => {
    const section = pullRequestRepositorySection({ repository: "forker/gadgets" }).join("\n");
    expect([
      section.includes("raised against `forker/gadgets`"),
      section.includes("Naming that exact address, `forker/gadgets`,"),
      section.includes("when `forker/gadgets` is itself a fork"),
      section.includes("the owner `forker` is an account"),
      section.includes("The name\n`gadgets` standing alone"),
      section.includes("acme"),
      section.includes("widgets"),
    ]).toEqual([true, true, true, true, true, false, false]);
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
