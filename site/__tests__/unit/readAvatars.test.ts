/*
 * An install whose roster carries no picture is an answer: `identity avatars` exits 3, `NO_AVATARS`, the allowlist row
 * declares it, and the pull-request page reads the runner's envelope as an empty roster rather than a failed read.
 */
import { describe, expect, it } from "vitest";

import { NO_AVATARS, readAvatars } from "../../components/live/readPeople";
import { liveResultOf } from "../../lib/liveVerbRun";
import { type LiveVerb, liveVerbFor } from "../../lib/liveVerbs";

const ROW: LiveVerb = liveVerbFor({ slug: "avatars" })!;
const AT = "2026-11-04T00:00:00.000Z";
const SENTENCE = "slopweaver identity avatars --source github --json exited 3: NO_AVATARS";
const ENVELOPE = { code: NO_AVATARS, kind: "expected-empty", why: SENTENCE };

describe("the avatars allowlist row", () => {
  it("answers exit 3 with the NO_AVATARS envelope, never a failed read", () => {
    const result = liveResultOf({
      outcome: { err: "", exitCode: 3, notMeasured: SENTENCE, ok: false, out: "", tookMs: 90 },
      receivedAtIso: AT,
      verb: ROW,
    });
    expect(result).toEqual({ observedAtIso: AT, ok: true, payload: ENVELOPE, stampedByRoute: true });
  });
});

describe("readAvatars", () => {
  it("reads the NO_AVATARS envelope as an empty roster", () => {
    const roster = readAvatars(ENVELOPE)!;
    expect([roster.count, roster.byId.size]).toEqual([0, 0]);
  });

  it("refuses an envelope naming another code, carrying no sentence, or any extra key", () => {
    expect([
      readAvatars({ ...ENVELOPE, code: "NO_READING" }),
      readAvatars({ code: NO_AVATARS, kind: "expected-empty" }),
      readAvatars({ ...ENVELOPE, people: [] }),
    ]).toEqual([undefined, undefined, undefined]);
  });

  it("keys a printed roster by source and native id", () => {
    const roster = readAvatars({
      people: [
        { avatarUrl: "https://avatars.example/ada.png", bot: false, name: "Ada", nativeId: "ada", source: "github" },
      ],
      warnings: [],
    })!;
    expect([...roster.byId.keys()]).toEqual(["github:ada"]);
  });
});
