/**
 * A captured-turn source is judged under its ASKED spelling before its real one is resolved, so a path lexically
 * under a `no-access` entry is refused without `realpathSync` touching anything inside it.
 */
import { describe, expect, it } from "vitest";

import { judgedAskedFirst } from "../../../../../cli/commands/store/importCaptureProtection.js";
import { protectionHitAny } from "../../../../../protectedPaths/decide.js";
import type { ProtectedPath } from "../../../../../protectedPaths/registry.js";

const ENTRY: ProtectedPath = {
  addedIso: "2026-11-21T10:37:21.000Z",
  mode: "no-access",
  path: "/u/private",
  why: "private dictations",
};

/** A spellings resolver that records every path it was asked to resolve, and maps one link to its target. */
function recordingResolver(): { resolved: string[]; spellingsOf: (args: { path: string }) => readonly string[] } {
  const resolved: string[] = [];
  return {
    resolved,
    spellingsOf: ({ path }) => {
      resolved.push(path);
      return path === "/u/link" ? [path, "/u/private/recordings"] : [path];
    },
  };
}

/** The search judgement the root of a leg gets. */
const judge: Parameters<typeof judgedAskedFirst>[0]["judge"] = (spellings) =>
  protectionHitAny({ access: "search", entries: [ENTRY], targets: spellings });

describe("judgedAskedFirst", () => {
  it("refuses a path lexically under a no-access entry without resolving it", () => {
    const { resolved, spellingsOf } = recordingResolver();

    expect(judgedAskedFirst({ judge, path: "/u/private/recordings", spellingsOf })).toEqual(ENTRY);
    expect(resolved).toEqual([]);
  });

  it("resolves a clear asked path, and refuses it when its real spelling is protected", () => {
    const { resolved, spellingsOf } = recordingResolver();

    expect(judgedAskedFirst({ judge, path: "/u/link", spellingsOf })).toEqual(ENTRY);
    expect(resolved).toEqual(["/u/link"]);
  });

  it("allows a path that is clear under both spellings", () => {
    const { resolved, spellingsOf } = recordingResolver();

    expect(judgedAskedFirst({ judge, path: "/u/.codex", spellingsOf })).toBe(undefined);
    expect(resolved).toEqual(["/u/.codex"]);
  });
});
