/**
 * Where the two captured-turn sources are read from: a flag always wins, and without one a source is read only for
 * the default home — so a `--home` rehearsal or a test never reads the operator's own dictations.
 */
import { describe, expect, it } from "vitest";

import {
  captureSourceWithheldBy,
  resolveCodexHome,
  resolveDictationsFolder,
  sourceNotResolvedNote,
  sourceWithheldNotes,
} from "../../../../store/fleet/captureSources.js";

const BASE = { defaultHome: "/u/.slopweaver", userHome: "/u" };

describe("resolveDictationsFolder", () => {
  it("reads Superwhisper's own default for the default home, however the home is spelled", () => {
    expect(resolveDictationsFolder({ ...BASE, flag: undefined, home: "/u/.slopweaver/" })).toBe(
      "/u/Documents/superwhisper/recordings",
    );
  });

  it("reads nothing for any other home without a flag", () => {
    expect(resolveDictationsFolder({ ...BASE, flag: undefined, home: "/tmp/rehearsal" })).toBe(undefined);
  });

  it("reads the flag's directory for any home", () => {
    expect(resolveDictationsFolder({ ...BASE, flag: "/r", home: "/tmp/rehearsal" })).toBe("/r");
  });
});

describe("resolveCodexHome", () => {
  it("prefers $CODEX_HOME over ~/.codex for the default home, and ignores an empty one", () => {
    expect(resolveCodexHome({ ...BASE, codexHomeEnv: "/c", flag: undefined, home: BASE.defaultHome })).toBe("/c");
    expect(resolveCodexHome({ ...BASE, codexHomeEnv: "", flag: undefined, home: BASE.defaultHome })).toBe("/u/.codex");
    expect(resolveCodexHome({ ...BASE, codexHomeEnv: undefined, flag: undefined, home: BASE.defaultHome })).toBe(
      "/u/.codex",
    );
  });

  it("reads nothing for any other home without a flag, even with $CODEX_HOME set", () => {
    expect(resolveCodexHome({ ...BASE, codexHomeEnv: "/c", flag: undefined, home: "/tmp/rehearsal" })).toBe(undefined);
  });

  it("reads the flag's directory over $CODEX_HOME", () => {
    expect(resolveCodexHome({ ...BASE, codexHomeEnv: "/c", flag: "/f", home: "/tmp/rehearsal" })).toBe("/f");
  });
});

describe("captureSourceWithheldBy", () => {
  const entry = {
    addedIso: "2026-11-21T10:37:21.000Z",
    mode: "no-access",
    path: "/u/Documents/superwhisper",
    why: "private dictations",
  } as const;

  it("withholds the default dictations folder when its parent is no-access", () => {
    expect(captureSourceWithheldBy({ entries: [entry], spellings: ["/u/Documents/superwhisper/recordings"] })).toEqual(
      entry,
    );
  });

  it("withholds a source that is an ancestor of a no-access entry, folded for case", () => {
    expect(captureSourceWithheldBy({ entries: [entry], spellings: ["/U/Documents"] })).toEqual(entry);
  });

  it("withholds on the real spelling when the asked one is clear", () => {
    expect(captureSourceWithheldBy({ entries: [entry], spellings: ["/u/link", "/u/Documents/superwhisper"] })).toEqual(
      entry,
    );
  });

  it("allows a sibling, and a source a read-only entry covers", () => {
    expect(captureSourceWithheldBy({ entries: [entry], spellings: ["/u/.codex"] })).toBe(undefined);
    expect(
      captureSourceWithheldBy({ entries: [{ ...entry, mode: "read-only" }], spellings: ["/u/Documents/superwhisper"] }),
    ).toBe(undefined);
  });
});

describe("sourceWithheldNotes", () => {
  it("names the source and the entry, then the owner's reason with its whitespace collapsed", () => {
    expect(
      sourceWithheldNotes({
        entry: { addedIso: "2026-11-21T10:37:21.000Z", mode: "no-access", path: "/u/sw", why: "private\n  words" },
        source: "/u/sw/recordings",
      }),
    ).toEqual([
      "NOT READ — /u/sw/recordings reaches /u/sw, no-access on the owner's protect list",
      "none of it was read; the owner's reason: private words",
    ]);
  });
});

describe("sourceNotResolvedNote", () => {
  it("names the flag that would read the source", () => {
    expect(sourceNotResolvedNote({ flag: "--codex-home" })).toContain("pass --codex-home <dir> to read one");
  });
});
