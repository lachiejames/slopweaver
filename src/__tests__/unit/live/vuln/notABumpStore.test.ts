/**
 * The not-a-bump domain: what decodes as a ruling document and what is refused, how a ruling matches a package,
 * and what an upsert leaves behind. The store port over it is `./notABumpPort.test.ts`.
 *
 * deleted-with-code: readNotABumpRulings, recordNotABumpRuling
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  checkNotABumpRuling,
  decodeNotABumpDocument,
  isNotABumpPackageSpelling,
  NotABumpErrors,
  type NotABumpRuling,
  packageIsNotABump,
  upsertNotABumpRuling,
} from "../../../../live/vuln/notABumpStore.js";

const REPO = "acme/acme-admin";

const SOURCE = "/home/not-a-bump.json";

/** One valid ruling, overridable field by field. */
function ruling(over: Partial<NotABumpRuling> = {}): NotABumpRuling {
  return {
    anchor: "knowledge:p-0000000000009007",
    package: "fastify",
    recordedIso: "2026-10-27T03:00:00.000Z",
    repo: REPO,
    why: "blocked behind the fastify 5 migration",
    ...over,
  };
}

describe("decodeNotABumpDocument", () => {
  it("reads every ruling a valid document holds, in order", () => {
    const entries = [ruling(), ruling({ package: "@fastify/*" })];

    expect(unwrap(decodeNotABumpDocument({ source: SOURCE, value: { entries } }))).toEqual({ entries });
  });

  it.each([
    ["an unknown key on a ruling", { entries: [{ ...ruling(), extra: 1 }] }, "extra"],
    ["an unknown top-level key", { entries: [], more: [] }, "more"],
    ["a repository that is not owner/name", { entries: [ruling({ repo: "acme-admin" })] }, "owner/name"],
    ["a wildcard other than a whole scope", { entries: [ruling({ package: "fastify*" })] }, "@scope/*"],
    ["a blank why", { entries: [ruling({ why: "  " })] }, "why"],
    ["a date that is not an instant", { entries: [ruling({ recordedIso: "27 Oct" })] }, "recordedIso"],
    ["the same package ruled twice", { entries: [ruling(), ruling({ why: "again" })] }, "ruled twice"],
  ])("refuses %s, naming it and the source", (_name, document, fragment) => {
    const error = unwrapErr(decodeNotABumpDocument({ source: SOURCE, value: document }));

    expect([error.code, error.source]).toEqual(["NOT_A_BUMP_UNREADABLE", SOURCE]);
    expect(error.message).toContain(fragment);
  });
});

describe("checkNotABumpRuling", () => {
  it("passes a valid ruling through unchanged", () => {
    expect(unwrap(checkNotABumpRuling({ ruling: ruling() }))).toEqual(ruling());
  });

  it("refuses a ruling with a wildcard other than a whole scope as a failed write", () => {
    const error = unwrapErr(checkNotABumpRuling({ ruling: ruling({ package: "fastify*" }) }));

    expect(error.code).toBe(NotABumpErrors.writeFailed({ why: "x" }).code);
    expect(error.message).toContain("@scope/*");
  });
});

describe("upsertNotABumpRuling", () => {
  it("appends a ruling for a new (repo, package) pair", () => {
    expect(upsertNotABumpRuling({ entries: [ruling()], ruling: ruling({ package: "@fastify/*" }) })).toEqual([
      ruling(),
      ruling({ package: "@fastify/*" }),
    ]);
  });

  it("replaces the older word about the same pair, moving the newer to the end", () => {
    const newer = ruling({ recordedIso: "2026-10-28T00:00:00.000Z", why: "still on fastify 4" });

    expect(upsertNotABumpRuling({ entries: [ruling(), ruling({ package: "@fastify/*" })], ruling: newer })).toEqual([
      ruling({ package: "@fastify/*" }),
      newer,
    ]);
  });

  it("keeps the same package in another repository as its own ruling", () => {
    expect(upsertNotABumpRuling({ entries: [ruling()], ruling: ruling({ repo: "acme/other" }) })).toEqual([
      ruling(),
      ruling({ repo: "acme/other" }),
    ]);
  });

  it("records the first ruling into no rulings", () => {
    expect(upsertNotABumpRuling({ entries: [], ruling: ruling() })).toEqual([ruling()]);
  });
});

describe("packageIsNotABump", () => {
  const rulings = [ruling(), ruling({ package: "@fastify/*" })];

  it.each([
    ["fastify", true],
    ["@fastify/reply-from", true],
    ["fastify-plugin", false],
    ["@fastifyx/core", false],
    ["@fastify", false],
    ["happy-dom", false],
  ])("%s → %s", (packageName, expected) => {
    expect(packageIsNotABump({ packageName, repo: REPO, rulings })).toBe(expected);
  });

  it("never reaches past the repository a ruling names", () => {
    expect(packageIsNotABump({ packageName: "fastify", repo: "acme/other", rulings })).toBe(false);
  });
});

describe("isNotABumpPackageSpelling", () => {
  it.each([
    ["fastify", true],
    ["@fastify/reply-from", true],
    ["@fastify/*", true],
    ["fastify*", false],
    ["@fastify/reply-*", false],
    ["*", false],
    ["two words", false],
  ])("%s → %s", (spelling, expected) => {
    expect(isNotABumpPackageSpelling({ spelling })).toBe(expected);
  });
});
