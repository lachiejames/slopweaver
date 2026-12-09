/*
 * The reviewer map's store port over the REAL register orchestration and an in-memory row: the row is the
 * authority, the retired `live/vuln/reviewers.json` is imported once and then read by nothing, a replace is one
 * compare-and-set never retried, and a store outage never falls back to the file.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ok, unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  VULN_REVIEWERS_STORE_SOURCE,
  type VulnReviewerError,
  VulnReviewerErrors,
  type VulnReviewerMap,
} from "../../../../live/vuln/reviewerMap.js";
import { readReviewerMapHomeImport } from "../../../../live/vuln/reviewerMapHomeImport.js";
import { vulnReviewerDomainSeams, vulnReviewerPortOver } from "../../../../live/vuln/reviewerMapStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { singletonRegister } from "../../../../store/singletonRegister.js";
import { FIXTURE_OUTAGE_REASON, memoryRevisionRows, memorySingletonStore } from "../../../singletonRegisterFixture.js";
import { memoryVulnReviewerPort, unavailableVulnReviewerPort } from "../../../vulnRegisterFixture.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-vulnrev-"));
  homes.push(home);
  return home;
}

const FIRST: VulnReviewerMap = {
  defaults: ["rosa-org"],
  fallbacks: [],
  logins: { "rosa-org": "U-ROSA" },
};

const SECOND: VulnReviewerMap = {
  defaults: ["jasper-org"],
  fallbacks: ["rosa-org"],
  logins: { "jasper-org": "U-JASPER", "rosa-org": "U-ROSA" },
};

/** Write raw text where an earlier build read the roster. */
function retire({ home, text }: { home: string; text: string }): string {
  const path = stateHomePaths({ home }).live.vuln.reviewersJson;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

describe("the reviewer map's store port", () => {
  it("names no row and no retired file as missing, never as an empty roster", async () => {
    const read = await memoryVulnReviewerPort().read({ home: freshHome() });

    expect(unwrapErr(read)).toEqual(VulnReviewerErrors.missing());
  });

  it("replaces into an empty store at revision 1 and reads the same map back", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryVulnReviewerPort({ store });
    unwrap(await port.replace({ home, map: FIRST }));

    expect([unwrap(await port.read({ home })), store.rows.get(home)!.revision]).toEqual([FIRST, 1]);
  });

  it("replaces an existing row whole, bumping its revision", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryVulnReviewerPort({ store });
    unwrap(await port.replace({ home, map: FIRST }));
    unwrap(await port.replace({ home, map: SECOND }));

    expect([unwrap(await port.read({ home })), store.rows.get(home)!.revision]).toEqual([SECOND, 2]);
  });

  it("imports the retired file once, then reads the row and never the file again", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryVulnReviewerPort({ store });
    retire({ home, text: JSON.stringify(FIRST) });
    const imported = unwrap(await port.read({ home }));
    retire({ home, text: JSON.stringify(SECOND) });
    const again = unwrap(await port.read({ home }));

    expect([imported, again, store.rows.get(home)!.revision]).toEqual([FIRST, FIRST, 1]);
  });

  it("names a retired file that is not JSON as invalid, citing the file", async () => {
    const home = freshHome();
    const path = retire({ home, text: "{" });
    const error = unwrapErr(await memoryVulnReviewerPort().read({ home }));

    expect(error).toMatchObject({ code: "REVIEWER_MAP_INVALID", source: path });
  });

  it("names a retired path that will not read as unreadable, citing the file", async () => {
    const home = freshHome();
    const path = stateHomePaths({ home }).live.vuln.reviewersJson;
    mkdirSync(path, { recursive: true });
    const error = unwrapErr(await memoryVulnReviewerPort().read({ home }));

    expect(error).toMatchObject({ code: "REVIEWER_MAP_UNREADABLE", path });
  });

  it("lets the owner replace the map over a retired file that will not decode, which is then never imported", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryVulnReviewerPort({ store });
    retire({ home, text: "{" });
    unwrap(await port.replace({ home, map: SECOND }));

    expect([unwrap(await port.read({ home })), store.rows.get(home)!.revision]).toEqual([SECOND, 1]);
  });

  it("names a stored row that is not a map as invalid, citing the row", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { defaults: [] }, revision: 3 });
    const error = unwrapErr(await memoryVulnReviewerPort({ store }).read({ home }));

    expect(error).toMatchObject({ code: "REVIEWER_MAP_INVALID", source: VULN_REVIEWERS_STORE_SOURCE });
  });

  it("refuses a replace whose row moved after its peek, once, leaving the winner in place", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryVulnReviewerPort({ store });
    unwrap(await port.replace({ home, map: FIRST }));
    let updates = 0;
    // Another `reviewers set` lands between this writer's peek and its compare-and-set: the peek sees revision 1,
    // the update pins to it, and the row is already at 2.
    const racing = vulnReviewerPortOver({
      register: singletonRegister({
        seams: {
          ...vulnReviewerDomainSeams(),
          connect: ({ home: at }) => {
            const rows = memoryRevisionRows<VulnReviewerError>({ home: at, store });
            return Promise.resolve(
              ok({
                ...rows,
                update: (request) => {
                  updates += 1;
                  store.rows.set(at, { document: structuredClone(SECOND), revision: 2 });
                  return rows.update(request);
                },
              }),
            );
          },
        },
      }),
    });
    const error = unwrapErr(await racing.replace({ home, map: FIRST }));

    expect([error, updates, store.rows.get(home)!.revision, unwrap(await port.read({ home }))]).toEqual([
      VulnReviewerErrors.revisionConflict({ expectedRevision: 1 }),
      1,
      2,
      SECOND,
    ]);
  });

  it("refuses a read during a store outage with the outage, never the retired file it could have read", async () => {
    const home = freshHome();
    retire({ home, text: JSON.stringify(SECOND) });
    const error = unwrapErr(await unavailableVulnReviewerPort().read({ home }));

    expect(error.code).toBe("REVIEWER_MAP_STORE_UNAVAILABLE");
    expect(error.message).toContain(FIXTURE_OUTAGE_REASON);
  });

  it("refuses a replace during a store outage", async () => {
    const error = unwrapErr(await unavailableVulnReviewerPort().replace({ home: freshHome(), map: FIRST }));

    expect(error.code).toBe("REVIEWER_MAP_STORE_UNAVAILABLE");
  });
});

describe("readReviewerMapHomeImport", () => {
  it("answers no file as nothing to import", () => {
    expect(readReviewerMapHomeImport({ home: freshHome() })).toEqual(ok(undefined));
  });

  it("decodes the retired file it finds", () => {
    const home = freshHome();
    retire({ home, text: JSON.stringify(SECOND) });

    expect(unwrap(readReviewerMapHomeImport({ home }))).toEqual(SECOND);
  });
});
