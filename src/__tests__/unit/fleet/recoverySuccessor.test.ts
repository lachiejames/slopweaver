/**
 * The doc a Recovery press seats a supervisor from: the chain's next number, and how the successor takes the pin.
 */
import { describe, expect, it } from "vitest";

import {
  nextSuccessorSlug,
  recoverySuccessorDoc,
  SUCCESSOR_SLUG_PREFIX,
  successorNumberOf,
} from "../../../fleet/recoverySuccessor.js";

describe("nextSuccessorSlug", () => {
  it("is one past the highest number any doc or journal holds, ignoring slugs outside the chain", () => {
    expect(
      nextSuccessorSlug({
        occupied: [
          "fresh-supervisor-handoff-9009",
          "fresh-supervisor-handoff-9528",
          "other-work",
          "fresh-supervisor-handoff-x",
        ],
      }),
    ).toBe("fresh-supervisor-handoff-9529");
  });

  it("starts the chain at 1 in a home with none", () => {
    expect(nextSuccessorSlug({ occupied: [] })).toBe(`${SUCCESSOR_SLUG_PREFIX}1`);
  });
});

describe("successorNumberOf", () => {
  it("reads the number, and nothing from a slug that only starts like one", () => {
    expect(
      ["fresh-supervisor-handoff-9041", "fresh-supervisor-handoff-9041-b", "seat"].map((slug) =>
        successorNumberOf({ slug }),
      ),
    ).toEqual([9041, undefined, undefined]);
  });
});

describe("recoverySuccessorDoc", () => {
  const common = {
    handoversDir: "/home/handovers",
    repo: "/repo",
    slug: "fresh-supervisor-handoff-9041",
    writtenAtIso: "2026-11-25T10:01:00.000Z",
  };

  it("takes over from a pinned chair, pointing at its doc rather than copying it", () => {
    const doc = recoverySuccessorDoc({
      ...common,
      predecessor: { label: "app:old-chair", slug: "fresh-supervisor-handoff-9040" },
    });
    expect(doc).toContain("slug: fresh-supervisor-handoff-9041\nrole: supervisor\n");
    expect(doc).toContain("replacing the chair on app:old-chair, which was down");
    expect(doc).toContain(
      "2. Run `slopweaver supervisor owner-turns` until it reports nothing left, then `slopweaver cmux takeover`.",
    );
    expect(doc).toContain("booted from `/home/handovers/fresh-supervisor-handoff-9040.md`");
  });

  it("is Recovery's doc byte for byte when no hand-off is passed", () => {
    const doc = recoverySuccessorDoc({
      ...common,
      predecessor: { label: "app:old-chair", slug: "fresh-supervisor-handoff-9040" },
    });
    expect(doc).toBe(
      [
        "---",
        "slug: fresh-supervisor-handoff-9041",
        "role: supervisor",
        "priority: p1",
        "status: ready",
        "blockedBy: []",
        "repo: /repo",
        "artifact: null",
        "doneWhen: []",
        'probeWaiver: "The outcome is the supervisor pin on this session, which `cmux takeover` itself checks; no repo-local command re-asserts a live pin."',
        'summary: "Fresh /slopweaver:supervisor seated by a Recovery press in the desktop app at 2026-11-25T10:01:00.000Z, replacing the chair on app:old-chair, which was down."',
        "workspace: self",
        'workspaceBecause: "the supervisor chair runs in the main checkout"',
        "---",
        "",
        "# Fresh supervisor, seated by Recovery",
        "",
        "You INVOKE `/slopweaver:supervisor` through the `Skill` tool as your first act (reading it is not running it).",
        "",
        "The owner pressed Recovery in the desktop app because the supervisor was down. Nobody wrote you a hand-off: this doc was written mechanically, and it is waiting for you to take the pin.",
        "",
        "1. Arm the sweep, as `skills/supervisor/reference/briefing-contract.md` § 7 says.",
        '2. Run `slopweaver supervisor owner-turns` until it reports nothing left, then `slopweaver cmux takeover`. Do this before reading anything else: the press reads the pin moving to you as the chair restarted. If it refuses, read its reason: run what it names when that is a read it wants first, and otherwise end this run with `slopweaver handover abandon fresh-supervisor-handoff-9041 --why "<the refusal, verbatim>"` and stop. The Recovery press that seated you closes this card and tries its next plan, so never ask the owner about a refusal. Never move the pin around a refusal, and never close another session to clear one.',
        "3. The chair before you was app:old-chair, booted from `/home/handovers/fresh-supervisor-handoff-9040.md`. Read that doc whole, but never an older hand-off doc it points you at: the state doc's current boot block (`skills/supervisor/SKILL.md` § 4) and the board (`slopweaver handover list`) carry what those held, so read them next, and rows written since that doc win over it.",
        "4. Once the picture is read, run `slopweaver supervisor reoriented` once, with no `--attempt`.",
        "",
      ].join("\n"),
    );
  });

  it("carries a hand-off note verbatim under its heading, with the watch's reasons, and still boots a supervisor", () => {
    const doc = recoverySuccessorDoc({
      ...common,
      handOff: {
        episodeId: "chair-hand-off:app-old",
        note: "Landing #12 is mid-queue; do not re-press it.\n",
        noteWaitSeconds: 600,
        reasons: ["plan-one Fable week 97%"],
      },
      predecessor: { label: "app:old-chair", slug: "fresh-supervisor-handoff-9040" },
    });
    expect(doc).toContain("slug: fresh-supervisor-handoff-9041\nrole: supervisor\n");
    expect(doc).toContain("You INVOKE `/slopweaver:supervisor` through the `Skill` tool as your first act");
    expect(doc).toContain("1. Arm the sweep, as `skills/supervisor/reference/briefing-contract.md` § 7 says.");
    expect(doc).toContain("then `slopweaver cmux takeover`. Do this before reading anything else: the control plane");
    // A hand-off's chair is not watched by a press, so it keeps saying why in its card rather than abandoning.
    expect(doc).toContain("and otherwise say why in this card and stop.");
    expect(doc).not.toContain("handover abandon");
    expect(doc).toContain("(`chair-hand-off:app-old`) because its watch said so:\n\n- plan-one Fable week 97%\n");
    expect(
      doc.endsWith(
        "## Hand-off note from the outgoing chair\n\nIts own words, verbatim. Step 3 stands over them: an older hand-off doc this note names is not one to read.\n\nLanding #12 is mid-queue; do not re-press it.\n",
      ),
    ).toBe(true);
  });

  it("keeps step 3's one-doc bound above a note that names an older hand-off doc", () => {
    const doc = recoverySuccessorDoc({
      ...common,
      handOff: {
        episodeId: "chair-hand-off:app-old",
        note: "Read fresh-supervisor-handoff-9039 WHOLE.\n",
        noteWaitSeconds: 600,
        reasons: ["plan-one Fable week 97%"],
      },
      predecessor: { label: "app:old-chair", slug: "fresh-supervisor-handoff-9040" },
    });
    expect(doc).toContain("Read that doc whole, but never an older hand-off doc it points you at:");
    expect(doc).toContain(
      "Step 3 stands over them: an older hand-off doc this note names is not one to read.\n\nRead fresh-supervisor-handoff-9039 WHOLE.\n",
    );
  });

  it("tells the successor to rebuild from files when no note arrived", () => {
    const doc = recoverySuccessorDoc({
      ...common,
      handOff: { episodeId: "chair-hand-off:app-old", note: undefined, noteWaitSeconds: 600, reasons: [] },
      predecessor: { label: "app:old-chair", slug: "fresh-supervisor-handoff-9040" },
    });
    expect(
      doc.endsWith(
        "## No hand-off note\n\nNo hand-off note arrived within 600s; rebuild the picture from files as a fresh chair does (skills/pickup).\n",
      ),
    ).toBe(true);
  });

  it("pins with no takeover where no chair was pinned, since a takeover with no predecessor refuses", () => {
    const doc = recoverySuccessorDoc({ ...common, predecessor: undefined });
    expect(doc).toContain("2. Run `slopweaver cmux pin`, with no `--workspace`, so the pin records this app session.");
    expect(doc).not.toContain("cmux takeover`.");
    expect(doc).toContain(
      "3. No supervisor pin record named a chair, so there is no predecessor doc: build the picture from the state doc's current boot block (`skills/supervisor/SKILL.md` § 4) and the board (`slopweaver handover list`).\n",
    );
  });

  it("sends a successor whose predecessor names no doc to the state doc and the board", () => {
    const doc = recoverySuccessorDoc({ ...common, predecessor: { label: "app:old-chair" } });
    expect(doc).toContain(
      "3. The chair before you was app:old-chair, and its ledger row names no handover doc: build the picture from the state doc's current boot block (`skills/supervisor/SKILL.md` § 4) and the board (`slopweaver handover list`).\n",
    );
  });
});
