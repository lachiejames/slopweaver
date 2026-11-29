import { describe, expect, it } from "vitest";

import { repositoryDrift } from "../../../../../cli/commands/github/repoIdentity.js";
import { manifestFake } from "../../../../githubRepoManifestFake.js";
import { manifestWorld } from "../../../../githubRepoManifestWorld.js";

const ADDRESS = { owner: "acme", repo: "widget" } as const;

describe("repositoryDrift", () => {
  it("finds nothing when the planned repository is still at its address", async () => {
    const api = manifestFake({ world: manifestWorld() });

    expect(await repositoryDrift({ address: ADDRESS, api, id: 101, publicOnly: false })).toEqual([]);
  });

  it("names a different repository at the address", async () => {
    const api = manifestFake({ world: manifestWorld() });

    expect(await repositoryDrift({ address: ADDRESS, api, id: 7, publicOnly: false })).toEqual([
      "acme/widget is now repository id 101, not the planned 7",
    ]);
  });

  it("names a public-only step on a repository that is not public", async () => {
    const api = manifestFake({ world: manifestWorld() });

    expect(await repositoryDrift({ address: ADDRESS, api, id: 101, publicOnly: true })).toEqual([
      "the repository is private now, so its public-only settings were not sent",
    ]);
  });

  it("names a repository that can no longer be read", async () => {
    const api = manifestFake({ world: manifestWorld({ gone: true }) });
    const drift = await repositoryDrift({ address: ADDRESS, api, id: 101, publicOnly: false });

    expect(drift.length).toBe(1);
    expect(drift[0]).toContain("the repository could not be read: ");
  });
});
