/**
 * The shared fixtures for the settled-evidence tests: the measured 17564 pull request, one screenshot and one run
 * link, and a board row parsed from real front matter by the board's own parser, so a field the tests read is the
 * field the board writes.
 */
import { type HandoverDoc, parseHandoverDoc } from "../../../../../handover/doc.js";

/** The pull request every settled-evidence case is about. */
export const PULL = { number: 17564, owner: "acme", repo: "acme-admin" } as const;
/** A screenshot URL a description carries. */
export const SHOT = "https://github.com/user-attachments/assets/a";
/** A CI run link a description carries. */
export const RUN = "https://github.com/acme/acme-admin/actions/runs/123";
/** A rewrite that demotes SHOT from an image to a plain link on PULL, so the settled ask's screenshot is lost. */
export const LOST_SHOT = { liveBody: `![shot](${SHOT})`, newBody: `[its screenshot](${SHOT})`, pull: PULL } as const;

/**
 * A board row parsed from front matter, the measured 17564 row's shape unless a field is overridden.
 *
 * @param slug the row's slug, which the refusal names
 * @param fields front-matter fields to override, or to drop with `undefined`
 * @returns the parsed row
 */
export function row({
  slug = "acme-admin-17564-gets-before-and-after-proof",
  fields = {},
}: {
  slug?: string;
  fields?: Readonly<Record<string, string | undefined>>;
}): HandoverDoc {
  const base: Record<string, string | undefined> = {
    kind: "ask",
    status: "ready",
    summary: "acme-admin 17564 gets before and after proof",
    settlement: "answered",
    settlementWitness: "https://github.com/acme/acme-admin/pull/17564",
    anchor: "transcript:a0000032-0000-4000-8000-000000000035#0633bdef-34d9-48a7-92cf-8e02bd019433",
    ownerWords: "it needs before and after proof with screenshots and links to the CI runs",
    ownerWordsAnchor: "transcript:a0000032-0000-4000-8000-000000000035#0633bdef-34d9-48a7-92cf-8e02bd019433",
    ownerWordsIso: "2026-09-25T02:41:26.704Z",
    ownerWordsWhere: "session",
    ownerWordsCut: "none",
    ...fields,
  };
  const lines = Object.entries(base)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return parseHandoverDoc({
    path: `/h/${slug}.md`,
    text: [`---`, `slug: ${slug}`, ...lines, `---`, "", "# Row"].join("\n"),
  });
}
