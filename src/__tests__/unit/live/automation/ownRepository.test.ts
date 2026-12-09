import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  ownRepositoryDeclaration,
  ownRepositoryStateOf,
  ownRepositoryUnresolvedLine,
  resolveOwnRepository,
} from "../../../../live/automation/ownRepository.js";
import {
  OwnRepositoryStoreErrors,
  readOwnRepositories,
  recordOwnRepository,
} from "../../../../live/automation/ownRepositoryStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { checkoutWithOrigin, declareMainCheckouts, originsAt, plainCheckout } from "../../../ownRepositoryFixture.js";
import { memoryOwnRepositoryPort, unavailableOwnRepositoryPort } from "../../../recipeStore/ownRepositoryFake.js";
import { FIXTURE_OUTAGE_REASON, memorySingletonStore } from "../../../singletonRegisterFixture.js";
import { REAL_GIT_TIMEOUT_MS } from "../../../tempGitRepo.js";

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "own-repository-home-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Write raw bytes where the history lives. */
function writeHistory({ text }: { readonly text: string }): string {
  const path = stateHomePaths({ home }).live.recipe.ownRepositoriesJson;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
  return path;
}

/**
 * Declare plain checkouts with these origins (a `null` slug has none) and answer the reader a resolution is given.
 *
 * @returns the fake `originOf` over the declared checkouts
 */
function declareOrigins({
  slugs,
}: {
  readonly slugs: readonly (string | null)[];
}): (args: { cwd: string }) => string | undefined {
  const declared = slugs.map((slug) => ({ path: plainCheckout(), slug }));
  declareMainCheckouts({ home, paths: declared.map(({ path }) => path) });
  return originsAt({
    origins: declared.flatMap(({ path, slug }) => (slug === null ? [] : [{ path, slug }])),
  });
}

describe("resolveOwnRepository (real git, scratch home)", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  // The one witness that the production reader is git's: every other case answers `origin` with a fake.
  it("answers the declared checkout named slopweaver, whatever else is declared, lower-cased", () => {
    const paths = [checkoutWithOrigin({ slug: "acme/widgets" }), checkoutWithOrigin({ slug: "Acme/Slopweaver" })];
    declareMainCheckouts({ home, paths });
    expect(unwrap(resolveOwnRepository({ home }))).toBe("acme/slopweaver");
  });
});

describe("resolveOwnRepository", () => {
  it("refuses a home declaring no such checkout, rather than guessing an address", () => {
    expect(unwrapErr(resolveOwnRepository({ home, originOf: () => undefined })).code).toBe("CHECKOUT_NAME_UNDECLARED");
  });

  it("refuses two owners' checkouts of that name, rather than picking one", () => {
    const originOf = declareOrigins({ slugs: ["acme/slopweaver", "widgets/slopweaver"] });
    expect(unwrapErr(resolveOwnRepository({ home, originOf })).code).toBe("CHECKOUT_NAME_AMBIGUOUS");
  });

  it("does not read a checkout with no origin as this repository", () => {
    const originOf = declareOrigins({ slugs: [null] });
    expect(unwrapErr(resolveOwnRepository({ home, originOf })).code).toBe("CHECKOUT_NAME_UNDECLARED");
  });

  it("reads each checkout's origin once, so a second read that fails cannot refuse the one that matched", () => {
    const paths = [plainCheckout(), plainCheckout()];
    declareMainCheckouts({ home, paths });
    const asked: string[] = [];
    const answers = new Map([
      [realpathSync(paths[0]!), "acme/widgets"],
      [realpathSync(paths[1]!), "Acme/Slopweaver"],
    ]);
    const originOf = ({ cwd }: { cwd: string }): string | undefined => {
      const path = realpathSync(cwd);
      // Only the first read answers, as an `origin` read that times out on its second attempt would.
      const answer = asked.includes(path) ? undefined : answers.get(path);
      asked.push(path);
      return answer;
    };
    expect(unwrap(resolveOwnRepository({ home, originOf }))).toBe("acme/slopweaver");
    expect(asked).toEqual(paths.map((path) => realpathSync(path)));
  });
});

describe("ownRepositoryDeclaration", () => {
  it("offers the compiled-in address and every recorded one as earlier shapes, and the origin as current", async () => {
    const originOf = declareOrigins({ slugs: ["acme/slopweaver"] });
    const ownRepositories = memoryOwnRepositoryPort();
    unwrap(await recordOwnRepository({ home, ownRepositories, repository: "widgets/slopweaver" }));
    expect(unwrap(await ownRepositoryDeclaration({ home, originOf, ownRepositories }))).toEqual({
      kind: "resolved",
      repository: "acme/slopweaver",
      supersededRepositories: ["lachiejames/slopweaver", "widgets/slopweaver"],
    });
  });

  it("carries an unresolved home as a state, with the line a report prints", async () => {
    const declaration = unwrap(
      await ownRepositoryDeclaration({ home, originOf: () => undefined, ownRepositories: memoryOwnRepositoryPort() }),
    );
    const state = ownRepositoryStateOf({ ownRepository: declaration });
    expect(state.kind).toBe("unresolved");
    expect(ownRepositoryUnresolvedLine({ state: state as Extract<typeof state, { kind: "unresolved" }> })).toBe(
      "OWN REPOSITORY UNRESOLVED — bump-drive-slopweaver and bump-fix-slopweaver are not declared on this install, " +
        "and a stored copy of either still fires as written, compared with nothing: no declared main checkout has a repository named slopweaver as " +
        "its `origin`, and a bare name is never read as a directory — pass an absolute path, or ./slopweaver for one " +
        "relative to here. Declared: none",
    );
  });

  it("refuses a history it cannot read on a resolved home, rather than leaving a moved row reading as somebody's edit", async () => {
    const originOf = declareOrigins({ slugs: ["acme/slopweaver"] });
    const path = writeHistory({ text: "not json" });
    const refused = unwrapErr(
      await ownRepositoryDeclaration({ home, originOf, ownRepositories: memoryOwnRepositoryPort() }),
    );
    expect(refused.code).toBe("OWN_REPOSITORIES_MALFORMED");
    expect(refused.message).toContain(path);
  });

  it("reads an unresolved home as unresolved whatever its history, so a bad one cannot hide that warning", async () => {
    writeHistory({ text: "not json" });
    const declared = await ownRepositoryDeclaration({
      home,
      originOf: () => undefined,
      ownRepositories: memoryOwnRepositoryPort(),
    });
    expect(unwrap(declared).kind).toBe("unresolved");
  });
});

describe("the own-repository history", () => {
  it("reads as empty with no row and no file", async () => {
    expect(unwrap(await readOwnRepositories({ home, ownRepositories: memoryOwnRepositoryPort() }))).toEqual([]);
  });

  it("appends in order, keeps every earlier address, and writes nothing on a repeat", async () => {
    const store = memorySingletonStore();
    const ownRepositories = memoryOwnRepositoryPort({ store });
    unwrap(await recordOwnRepository({ home, ownRepositories, repository: "acme/slopweaver" }));
    unwrap(await recordOwnRepository({ home, ownRepositories, repository: "widgets/slopweaver" }));
    unwrap(await recordOwnRepository({ home, ownRepositories, repository: "acme/slopweaver" }));
    expect(unwrap(await readOwnRepositories({ home, ownRepositories }))).toEqual([
      "acme/slopweaver",
      "widgets/slopweaver",
    ]);
    expect(store.rows.get(home)!.revision).toBe(2);
  });

  it("imports the retired file once, and never reads it again", async () => {
    writeHistory({ text: '{"schemaVersion":1,"repositories":["acme/slopweaver"]}' });
    const ownRepositories = memoryOwnRepositoryPort();
    expect(unwrap(await readOwnRepositories({ home, ownRepositories }))).toEqual(["acme/slopweaver"]);
    writeHistory({ text: '{"schemaVersion":1,"repositories":["widgets/slopweaver"]}' });
    expect(unwrap(await readOwnRepositories({ home, ownRepositories }))).toEqual(["acme/slopweaver"]);
  });

  it.each([
    ["a wrong schema version", '{"schemaVersion":2,"repositories":[]}'],
    ["an unknown key", '{"schemaVersion":1,"repositories":[],"extra":true}'],
    ["a slug with no owner", '{"schemaVersion":1,"repositories":["slopweaver"]}'],
    ["a slug that is not canonical", '{"schemaVersion":1,"repositories":["Acme/slopweaver"]}'],
  ])("refuses to import %s", async (_label, text) => {
    writeHistory({ text });
    const read = await readOwnRepositories({ home, ownRepositories: memoryOwnRepositoryPort() });
    expect(unwrapErr(read).code).toBe("OWN_REPOSITORIES_MALFORMED");
  });

  it("refuses a directory where the file belongs, and does not record over it", async () => {
    mkdirSync(stateHomePaths({ home }).live.recipe.ownRepositoriesJson, { recursive: true });
    const ownRepositories = memoryOwnRepositoryPort();
    expect(unwrapErr(await readOwnRepositories({ home, ownRepositories })).code).toBe("OWN_REPOSITORIES_UNREADABLE");
    expect(unwrapErr(await recordOwnRepository({ home, ownRepositories, repository: "acme/slopweaver" })).code).toBe(
      "OWN_REPOSITORIES_UNREADABLE",
    );
  });

  it("refuses with the outage on a store that is down, never reading the retired file", async () => {
    writeHistory({ text: "not json" });
    const read = await readOwnRepositories({ home, ownRepositories: unavailableOwnRepositoryPort() });
    expect(unwrapErr(read)).toEqual(
      OwnRepositoryStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }),
    );
  });

  it("refuses an append a racing pass beat, once, so neither address is dropped", async () => {
    const store = memorySingletonStore();
    const ownRepositories = memoryOwnRepositoryPort({ store });
    unwrap(await recordOwnRepository({ home, ownRepositories, repository: "acme/slopweaver" }));
    const racing: typeof ownRepositories = {
      read: ownRepositories.read,
      replace: async (request) => {
        unwrap(await recordOwnRepository({ home, ownRepositories, repository: "widgets/slopweaver" }));
        return ownRepositories.replace(request);
      },
    };
    expect(
      unwrapErr(await recordOwnRepository({ home, ownRepositories: racing, repository: "other/slopweaver" })),
    ).toEqual(OwnRepositoryStoreErrors.revisionConflict({ expectedRevision: 1 }));
    expect(unwrap(await readOwnRepositories({ home, ownRepositories }))).toEqual([
      "acme/slopweaver",
      "widgets/slopweaver",
    ]);
  });
});
