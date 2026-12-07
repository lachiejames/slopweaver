/**
 * The transient-references gate over a test's data for the two classes that read it beside prose: an owner turn
 * id and a named call record. A real-shaped one is counted in a fixture literal, JSON, JSONL and a fixture's own
 * path; the reserved synthetic form (turn `000`, a call id of a hex letter, zeroes and two digits) is allowed
 * everywhere. Every real-shaped id here is invented, and no installation's.
 */
import { describe, expect, it } from "vitest";
import { callIdOf, isSyntheticCallId, isSyntheticTurnId } from "../../../devLint/transientReferenceSynthetic.js";
import { scanTransientReferences } from "../../../devLint/transientReferences.js";

/** A real-shaped UUID, invented, assembled so the repository spells no literal one an inventory would report. */
const UUID = ["5b2e9c41", "7d3a", "4f60", "9b18", "2c7e4a913d05"].join("-");

/** The parts of a counted hit a case asserts. */
const found = ({ path, content }: { path: string; content: string }) =>
  scanTransientReferences({ content, path }).map((hit) => ({ kind: hit.kind, match: hit.match }));

describe("the reserved synthetic forms", () => {
  it("reserves turn zero with a two- or three-digit item, bare, named or hyphen-joined", () => {
    const judged = ["000-01", "owner turn 000-02", "turn-000-011", "000-1", "001-01", "318-4", "x000-01"].map((text) =>
      isSyntheticTurnId({ text }),
    );

    expect(judged).toStrictEqual([true, true, true, false, false, false, false]);
  });

  it("strips a call record's name and separators, leaving its id", () => {
    const ids = ["call:e0000001", "talk-call:b7c4e2a9", "voice call #e0000002", "transcript d81f3a6c"].map((text) =>
      callIdOf({ text }),
    );

    expect(ids).toStrictEqual(["e0000001", "b7c4e2a9", "e0000002", "d81f3a6c"]);
  });

  it("reserves a hex letter, zeroes and two digits, its 0000 slug, or a whole UUID whose second group is 0000", () => {
    const judged = [
      "call:e0000001",
      "talk-E0000002",
      "talk-e00000050000",
      "talk:7b3e91c4-0000-4000-8000-000000000001",
      "talk-call:b7c4e2a9",
      "call:10000001",
      "talk:e0001234",
      `talk:${UUID}`,
    ].map((text) => isSyntheticCallId({ text }));

    expect(judged).toStrictEqual([true, true, true, true, false, false, false, false]);
  });
});

describe("turn and call ids in a test's data", () => {
  const FIXTURE = "src/__tests__/unit/x.test.ts";
  const JSON_FIXTURE = "src/__tests__/fixtures/x.json";

  it("counts a real-shaped owner turn, named or bare, in a fixture literal and in JSON", () => {
    const said = "OWNER RULING 318-4: lands, then 322-7.";

    expect(found({ content: `note({ why: "${said}" });`, path: FIXTURE })).toStrictEqual([
      { kind: "turn-id", match: "OWNER RULING 318-4" },
      { kind: "turn-id", match: "322-7" },
    ]);
    expect(found({ content: JSON.stringify({ why: said }), path: JSON_FIXTURE })).toStrictEqual([
      { kind: "turn-id", match: "OWNER RULING 318-4" },
      { kind: "turn-id", match: "322-7" },
    ]);
  });

  it("allows turn zero wherever it is written, and counts turn one", () => {
    const said = "owner turn 000-01, then 000-02 and turn 000-021";

    expect(found({ content: `note({ why: "${said}" });`, path: FIXTURE })).toStrictEqual([]);
    expect(found({ content: JSON.stringify({ why: said }), path: JSON_FIXTURE })).toStrictEqual([]);
    expect(found({ content: `${said}; owner turn 001-01`, path: "docs/a.md" })).toStrictEqual([
      { kind: "turn-id", match: "owner turn 001-01" },
    ]);
  });

  it("counts a turn id joined into a file or slug name, and allows turn zero there", () => {
    const names = "owner-turn-318-44.txt, turn-322-7-ruling, owner-turn-000-19.txt, return-123-4, turn-12-3-4";

    expect(found({ content: `put({ path: "${names}" });`, path: FIXTURE })).toStrictEqual([
      { kind: "turn-id", match: "turn-318-44" },
      { kind: "turn-id", match: "turn-322-7" },
    ]);
  });

  it("never reads the year and month of a dated ruling line as a turn in JSON", () => {
    expect(
      found({ content: JSON.stringify({ line: "- STEER 2026-01-02, the owner" }), path: JSON_FIXTURE }),
    ).toStrictEqual([]);
  });

  it("counts a real-shaped call head in a fixture literal, in JSON and in JSONL", () => {
    const line = JSON.stringify({ anchor: "talk-call:b7c4e2a9#12" });

    expect(found({ content: `parse({ anchor: "transcript:d81f3a6c#9c2e5b71" });`, path: FIXTURE })).toStrictEqual([
      { kind: "call-id", match: "transcript:d81f3a6c" },
    ]);
    expect(found({ content: line, path: JSON_FIXTURE })).toStrictEqual([
      { kind: "call-id", match: "talk-call:b7c4e2a9" },
    ]);
    expect(found({ content: `${line}\n${line}\n`, path: "src/__tests__/fixtures/x.jsonl" })).toStrictEqual([
      { kind: "call-id", match: "talk-call:b7c4e2a9" },
      { kind: "call-id", match: "talk-call:b7c4e2a9" },
    ]);
  });

  it("allows a reserved call id wherever it is written, a prose UUID still a session id", () => {
    const ids = "call:e0000001, talk-E0000002, talk-e00000050000, artifact:e0000003-0000-4000-8000-000000000003";

    expect(found({ content: `parse({ ids: "${ids}" });`, path: FIXTURE })).toStrictEqual([]);
    expect(found({ content: JSON.stringify({ ids }), path: JSON_FIXTURE })).toStrictEqual([]);
    expect(found({ content: ids.replace("call:e0000001, ", ""), path: "docs/a.md" })).toStrictEqual([
      { kind: "session-id", match: "e0000003-0000-4000-8000-000000000003" },
    ]);
  });

  it("judges a whole UUID behind a call name whole, never its real-looking first group alone", () => {
    const reserved = "talk:7b3e91c4-0000-4000-8000-000000000001";
    const real = `artifact:${UUID}`;

    expect(found({ content: `parse({ a: "${reserved}" });`, path: FIXTURE })).toStrictEqual([]);
    expect(found({ content: `parse({ a: "${real}" });`, path: FIXTURE })).toStrictEqual([
      { kind: "call-id", match: real },
    ]);
    expect(found({ content: `parse({ a: "talk:c2d84e1f-40a4" });`, path: FIXTURE })).toStrictEqual([
      { kind: "call-id", match: "talk:c2d84e1f" },
    ]);
  });

  it("leaves an all-decimal call id unread, the stated residue that keeps a count and a phone number out", () => {
    const text = "call:10000001, per call 186000, call 0412345678, talk-call:b7c4e2a9";

    expect(found({ content: JSON.stringify({ text }), path: JSON_FIXTURE })).toStrictEqual([
      { kind: "call-id", match: "talk-call:b7c4e2a9" },
    ]);
  });

  it("still leaves a relay id, a Codex pass and a review finding in a test's data unread", () => {
    const labels = "relay 20260921T031652Z-abcdef012345, Codex r3, finding r1-07";

    expect(found({ content: `parse({ labels: "${labels}" });`, path: FIXTURE })).toStrictEqual([]);
    expect(found({ content: JSON.stringify({ labels }), path: JSON_FIXTURE })).toStrictEqual([]);
  });

  it("counts a fixture named for a real call by its path, and allows one named for a reserved id", () => {
    const hits = scanTransientReferences({
      content: "{}",
      path: "src/__tests__/fixtures/queue-order/call-a4b9c3d7.json",
    });

    expect(hits.map((hit) => ({ kind: hit.kind, match: hit.match, surface: hit.surface }))).toStrictEqual([
      { kind: "call-id", match: "call-a4b9c3d7", surface: "path" },
    ]);
    expect(found({ content: "{}", path: "src/__tests__/fixtures/queue-order/call-e0000019.json" })).toStrictEqual([]);
  });

  it("keeps a path hit and a content hit at the same offset as two findings, the path first", () => {
    const hits = scanTransientReferences({ content: "call-a4b9c3d7", path: "call-a4b9c3d7.md" });

    expect(hits.map((hit) => `${hit.surface}:${String(hit.offset)}:${hit.match}`)).toStrictEqual([
      "path:0:call-a4b9c3d7",
      "content:0:call-a4b9c3d7",
    ]);
  });
});
