/**
 * The team repository registry over the store: the retired file imported ONCE (absent reads as none, anything broken
 * is a typed error that never reads as none), a store outage refused without reading the file, a write that is one
 * compare-and-set refused — and not retried — when another writer landed first.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  addTeamRepository,
  parseTeamRepositoryRegistration,
  readTeamRepositories,
  TeamRepositoryStoreErrors,
  writeTeamRepositories,
} from "../../../../live/automation/teamRepositoryStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryTeamRepositoryPort, unavailableTeamRepositoryPort } from "../../../recipeStore/teamRepositoryFake.js";
import { FIXTURE_OUTAGE_REASON, memorySingletonStore } from "../../../singletonRegisterFixture.js";

const ACME = { repository: "acme/acme-admin" } as const;
const WIDGETS = { repository: "acme/widgets" } as const;

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "team-repositories-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Where the retired registry lives under the throwaway home. */
const registryPath = (): string => stateHomePaths({ home }).live.recipe.teamRepositoriesJson;

/** Put `text` at the retired registry path, creating its directory. */
function seed({ text }: { text: string | Buffer }): void {
  mkdirSync(dirname(registryPath()), { recursive: true });
  writeFileSync(registryPath(), text);
}

/** Read the registry through a fresh in-memory port. */
function readFresh(): ReturnType<typeof readTeamRepositories> {
  return readTeamRepositories({ home, teamRepositories: memoryTeamRepositoryPort() });
}

describe("readTeamRepositories, importing the retired file once", () => {
  it("reads a home with no row and no file as none registered", async () => {
    expect(unwrap(await readFresh())).toEqual({ kind: "absent", repositories: [], revision: undefined });
  });

  it("imports an empty registry as present and empty, at revision 1", async () => {
    seed({ text: '{"schemaVersion":2,"repositories":[]}' });
    expect(unwrap(await readFresh())).toEqual({ kind: "present", repositories: [], revision: 1 });
  });

  it("projects a schema-1 registry, actors and all, to its repositories", async () => {
    seed({
      text:
        '{"schemaVersion":1,"repositories":[{"repository":"Acme/Acme-Admin","author":"someone",' +
        '"renovateAuthor":"app/renovate"},{"repository":"acme/widgets","author":"someone"}]}',
    });
    expect(unwrap(await readFresh())).toEqual({ kind: "present", repositories: [ACME, WIDGETS], revision: 1 });
  });

  it("never reads the file again once its row exists, so a later edit to it is ignored", async () => {
    seed({ text: JSON.stringify({ repositories: [WIDGETS], schemaVersion: 2 }) });
    const port = memoryTeamRepositoryPort();
    expect(unwrap(await readTeamRepositories({ home, teamRepositories: port })).repositories).toEqual([WIDGETS]);
    seed({ text: "{" });
    expect(unwrap(await readTeamRepositories({ home, teamRepositories: port })).repositories).toEqual([WIDGETS]);
  });

  it("still refuses a schema-1 registry whose actor is malformed, never reading it as none", async () => {
    seed({ text: '{"schemaVersion":1,"repositories":[{"repository":"acme/widgets","author":"some one"}]}' });
    const error = unwrapErr(await readFresh());
    expect(error.code).toBe("TEAM_REPOSITORIES_MALFORMED");
    expect(error.message).toContain("repositories.0.author: a non-empty login with no whitespace");
  });

  it("refuses a body that is not JSON, never reading it as none registered", async () => {
    seed({ text: "{" });
    const error = unwrapErr(await readFresh());
    expect(error.code).toBe("TEAM_REPOSITORIES_MALFORMED");
    expect(error.message).toContain(`the team repository registry at ${registryPath()} is malformed: `);
  });

  it("refuses bytes that are not UTF-8, which a lossy decode would have read as a valid author", async () => {
    seed({
      text: Buffer.concat([
        Buffer.from('{"schemaVersion":1,"repositories":[{"repository":"acme/widgets","author":"', "utf8"),
        Buffer.from([0xff]),
        Buffer.from('"}]}', "utf8"),
      ]),
    });
    const error = unwrapErr(await readFresh());
    expect(error.code).toBe("TEAM_REPOSITORIES_MALFORMED");
    expect(error.message).toContain(`the team repository registry at ${registryPath()} is malformed: `);
  });

  it("refuses a schema-2 registration still carrying an actor", async () => {
    seed({ text: '{"schemaVersion":2,"repositories":[{"repository":"acme/widgets","author":"someone"}]}' });
    const error = unwrapErr(await readFresh());
    expect(error.code).toBe("TEAM_REPOSITORIES_MALFORMED");
    expect(error.message).toContain("repositories.0");
  });

  it("refuses a key the strict schema does not know", async () => {
    seed({ text: '{"schemaVersion":2,"repositories":[{"repository":"acme/widgets","colour":"blue"}]}' });
    const error = unwrapErr(await readFresh());
    expect(error.code).toBe("TEAM_REPOSITORIES_MALFORMED");
    expect(error.message).toContain("repositories.0");
  });

  it("refuses a retired path it cannot read as a file, never reading it as absent", async () => {
    mkdirSync(registryPath(), { recursive: true });
    const error = unwrapErr(await readFresh());
    expect(error.code).toBe("TEAM_REPOSITORIES_UNREADABLE");
    expect(error.message).toContain(`cannot read the team repository registry at ${registryPath()}: `);
  });

  it("refuses a schema version this build does not read", async () => {
    seed({ text: '{"schemaVersion":3,"repositories":[]}' });
    expect(unwrapErr(await readFresh()).code).toBe("TEAM_REPOSITORIES_MALFORMED");
  });

  it("refuses a repository registered twice, whatever its case", async () => {
    seed({ text: JSON.stringify({ repositories: [WIDGETS, { repository: "Acme/Widgets" }], schemaVersion: 2 }) });
    expect(unwrapErr(await readFresh())).toEqual(
      TeamRepositoryStoreErrors.malformed({ issues: ["acme/widgets is registered twice"], path: registryPath() }),
    );
  });

  it("refuses two repositories sharing the name their recipe ids are keyed on", async () => {
    seed({ text: JSON.stringify({ repositories: [WIDGETS, { repository: "other/widgets" }], schemaVersion: 2 }) });
    expect(unwrapErr(await readFresh())).toEqual(
      TeamRepositoryStoreErrors.idCollision({
        repositories: ["acme/widgets", "other/widgets"],
        repositoryName: "widgets",
      }),
    );
  });

  it("refuses a dangling symlink at the retired path, though its read fails as ENOENT", async () => {
    mkdirSync(dirname(registryPath()), { recursive: true });
    symlinkSync(join(home, "nowhere.json"), registryPath());
    expect(unwrapErr(await readFresh()).code).toBe("TEAM_REPOSITORIES_UNREADABLE");
  });

  it("refuses a special file at the retired path before reading it, so a FIFO cannot block the read", async () => {
    mkdirSync(dirname(registryPath()), { recursive: true });
    symlinkSync("/dev/null", registryPath());
    const error = unwrapErr(await readFresh());
    expect(error.code).toBe("TEAM_REPOSITORIES_UNREADABLE");
    expect(error.message).toContain("not a regular file");
  });
});

describe("readTeamRepositories over a store that is down", () => {
  it("refuses with the outage and never reads the retired file — a broken one stays unread", async () => {
    seed({ text: "{" });
    expect(unwrapErr(await readTeamRepositories({ home, teamRepositories: unavailableTeamRepositoryPort() }))).toEqual(
      TeamRepositoryStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }),
    );
  });
});

describe("writeTeamRepositories", () => {
  it("creates the row when none exists, which the reader reads back", async () => {
    const port = memoryTeamRepositoryPort();
    unwrap(
      await writeTeamRepositories({
        expectedRevision: undefined,
        home,
        repositories: [ACME, WIDGETS],
        teamRepositories: port,
      }),
    );
    expect(unwrap(await readTeamRepositories({ home, teamRepositories: port }))).toEqual({
      kind: "present",
      repositories: [ACME, WIDGETS],
      revision: 1,
    });
  });

  it("refuses a write pinned to a revision another writer moved, once, leaving that writer's registry standing", async () => {
    const store = memorySingletonStore();
    const first = memoryTeamRepositoryPort({ store });
    const second = memoryTeamRepositoryPort({ store });
    unwrap(
      await writeTeamRepositories({ expectedRevision: undefined, home, repositories: [ACME], teamRepositories: first }),
    );
    unwrap(
      await writeTeamRepositories({ expectedRevision: 1, home, repositories: [WIDGETS], teamRepositories: second }),
    );
    const opened = store.opened;
    expect(
      unwrapErr(
        await writeTeamRepositories({ expectedRevision: 1, home, repositories: [ACME], teamRepositories: first }),
      ),
    ).toEqual(TeamRepositoryStoreErrors.revisionConflict({ expectedRevision: 1 }));
    expect(store.opened).toBe(opened + 1);
    expect(store.rows.get(home)).toEqual({ document: { repositories: [WIDGETS], schemaVersion: 2 }, revision: 2 });
  });
});

describe("parseTeamRepositoryRegistration", () => {
  it("lower-cases the repository", () => {
    expect(unwrap(parseTeamRepositoryRegistration({ registration: { repository: "Acme/Widgets" } }))).toEqual(WIDGETS);
  });

  it("names the flag of the field it refuses", () => {
    const refused = parseTeamRepositoryRegistration({ registration: { repository: "acme" } });
    expect(unwrapErr(refused)).toEqual(["--repo: one `owner/name` pair with no whitespace"]);
  });
});

describe("addTeamRepository", () => {
  it("answers the same list for a repeat, so a caller can tell nothing changed", () => {
    const current = [ACME];
    expect(unwrap(addTeamRepository({ current, registration: ACME }))).toBe(current);
  });

  it("keeps the registry sorted by repository whatever order they arrive in", () => {
    const next = unwrap(addTeamRepository({ current: [WIDGETS], registration: ACME }));
    expect(next.map((entry) => entry.repository)).toEqual(["acme/acme-admin", "acme/widgets"]);
  });

  it("refuses a second repository sharing a registered one's name", () => {
    const refused = unwrapErr(addTeamRepository({ current: [WIDGETS], registration: { repository: "other/widgets" } }));
    expect(refused.message).toBe(
      "acme/widgets and other/widgets share the name `widgets`, which keys every one of their recipe ids — only one " +
        "of them can be registered",
    );
  });
});
