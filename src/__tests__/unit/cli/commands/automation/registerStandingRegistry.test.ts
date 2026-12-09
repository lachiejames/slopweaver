/**
 * The one line `automation register-standing` says about the team-repository registry: nothing when no registration
 * was asked for, and the outcome and the repository otherwise, so a dry run reads differently from a write.
 */
import { describe, expect, it } from "vitest";

import { teamRepositoryLines } from "../../../../../cli/commands/automation/registerStandingRegistry.js";

describe("teamRepositoryLines", () => {
  it("says nothing when no registration was asked for", () => {
    expect(teamRepositoryLines({ outcome: { kind: "none-requested" } })).toEqual([]);
  });

  it("names a written registration and its repository", () => {
    expect(teamRepositoryLines({ outcome: { kind: "registered", repository: "acme/web" } })).toEqual([
      "automation register-standing · registered team repository acme/web",
    ]);
  });

  it("says a dry run WOULD register, so it never reads as written", () => {
    expect(teamRepositoryLines({ outcome: { kind: "would-register", repository: "acme/web" } })).toEqual([
      "automation register-standing · would register team repository acme/web",
    ]);
  });

  it("says a repository already on the registry was left as it stood", () => {
    expect(teamRepositoryLines({ outcome: { kind: "already-registered", repository: "acme/web" } })).toEqual([
      "automation register-standing · already registered team repository acme/web",
    ]);
  });
});
