/**
 * The retired `live/slack/` readers the turn records import once: what each directory becomes, that a file which is
 * not JSON imports as the stand-in its decoder rejects rather than blocking the register, and that a directory that
 * exists but will not read refuses the whole import with a typed error naming it.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { checkpointLogImportFiles, progressImportFiles } from "../../../../live/turn/turnLedgerHomeImport.js";
import { TurnRecordErrors } from "../../../../live/turn/turnRecordErrors.js";
import {
  checkpointDraftsImport,
  detectiveWavesImport,
  dispatchesImport,
  retiredTurnLayout,
  reviewPacketsImport,
  reviewRecordsImport,
  reviewVerdictsImport,
  UNPARSEABLE_IMPORT_FIELD,
} from "../../../../live/turn/turnRecordHomeImport.js";

const KEY = "C0TEST-1789600000.000100";
const WRITTEN = new Date("2026-09-17T01:02:03.000Z");

describe("the turn records' one-time import readers", () => {
  const homes: string[] = [];
  const freshHome = (): string => {
    const home = mkdtempSync(join(tmpdir(), "sw-turn-import-"));
    homes.push(home);
    return home;
  };
  afterEach(() => {
    for (const home of homes.splice(0)) {
      chmodSync(home, 0o700);
      rmSync(home, { force: true, recursive: true });
    }
  });

  /** Write one retired file, stamped with a known modification time. */
  const seed = ({ path, text }: { path: string; text: string }): void => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
    utimesSync(path, WRITTEN, WRITTEN);
  };

  it("reads nothing at all from a home that never wrote the directory", () => {
    const home = freshHome();
    expect(unwrap(dispatchesImport({ home }))).toEqual({ state: "absent" });
    expect(unwrap(progressImportFiles({ home }))).toEqual([]);
  });

  it("keys a flat record by its file's stem, keeps its parsed JSON and stamps it with the file's own instant", () => {
    const home = freshHome();
    seed({ path: join(retiredTurnLayout({ home }).dispatches, `${KEY}.json`), text: '{"schemaVersion":4}' });
    expect(unwrap(dispatchesImport({ home }))).toEqual({
      records: [{ key: KEY, updatedAt: WRITTEN, value: { schemaVersion: 4 } }],
      state: "present",
    });
  });

  it("imports a file that is not JSON as the stand-in every decoder rejects, never blocking the register", () => {
    const home = freshHome();
    seed({ path: join(retiredTurnLayout({ home }).dispatches, `${KEY}.json`), text: "{torn" });
    let parseError = "";
    try {
      JSON.parse("{torn");
    } catch (error) {
      parseError = (error as Error).message;
    }
    expect(unwrap(dispatchesImport({ home }))).toEqual({
      records: [{ key: KEY, updatedAt: WRITTEN, value: { [UNPARSEABLE_IMPORT_FIELD]: `not JSON: ${parseError}` } }],
      state: "present",
    });
  });

  it("splits one review directory into its record, packet and verdict registers, under the keys each uses", () => {
    const home = freshHome();
    const dir = join(retiredTurnLayout({ home }).reviews, KEY);
    seed({ path: join(dir, "record.json"), text: '{"round":1}' });
    seed({ path: join(dir, "packet.md"), text: "# packet" });
    seed({ path: join(dir, "verdict.json"), text: "not even JSON" });
    seed({ path: join(dir, "verdict-superseded-a-2026-09-10T13-34-39-172Z.json"), text: "{}" });
    seed({ path: join(dir, "verdict-claim-1-abc.json"), text: "a claim a crashed process held" });
    expect(unwrap(reviewRecordsImport({ home }))).toEqual({
      records: [{ key: KEY, updatedAt: WRITTEN, value: { round: 1 } }],
      state: "present",
    });
    expect(unwrap(reviewPacketsImport({ home }))).toEqual({
      records: [{ key: KEY, updatedAt: WRITTEN, value: { markdown: "# packet" } }],
      state: "present",
    });
    expect(unwrap(reviewVerdictsImport({ home }))).toEqual({
      records: [
        {
          key: `${KEY}/verdict-superseded-a-2026-09-10T13-34-39-172Z.json`,
          updatedAt: WRITTEN,
          value: { text: "{}" },
        },
        { key: `${KEY}/verdict.json`, updatedAt: WRITTEN, value: { text: "not even JSON" } },
      ],
      state: "present",
    });
  });

  it("imports a checkpoint directory as its drafts' bytes and its log as one stream", () => {
    const home = freshHome();
    const dir = join(retiredTurnLayout({ home }).checkpoints, KEY);
    seed({ path: join(dir, "draft-sha256-aaaa.json"), text: '{ "answer":  "kept byte for byte" }' });
    seed({ path: join(dir, "log.jsonl"), text: '{"draftFile":"draft-sha256-aaaa.json"}\n' });
    expect(unwrap(checkpointDraftsImport({ home }))).toEqual({
      records: [
        {
          key: `${KEY}/draft-sha256-aaaa.json`,
          updatedAt: WRITTEN,
          value: { text: '{ "answer":  "kept byte for byte" }' },
        },
      ],
      state: "present",
    });
    expect(unwrap(checkpointLogImportFiles({ home }))).toEqual([
      {
        path: join(dir, "log.jsonl"),
        recordedAt: WRITTEN,
        relativePath: `live/slack/checkpoints/${KEY}/log.jsonl`,
        stream: KEY,
      },
    ]);
  });

  it("imports each detective wave's record and nothing else of the wave", () => {
    const home = freshHome();
    const wave = join(retiredTurnLayout({ home }).detectives, KEY, "store-1789600000000");
    seed({ path: join(wave, "wave.json"), text: '{"detectives":2}' });
    seed({ path: join(wave, "report-1.md"), text: "prose" });
    expect(unwrap(detectiveWavesImport({ home }))).toEqual({
      records: [{ key: `${KEY}/store-1789600000000`, updatedAt: WRITTEN, value: { detectives: 2 } }],
      state: "present",
    });
  });

  it("refuses the whole import, naming the directory, when one exists and will not read", () => {
    const home = freshHome();
    const dir = retiredTurnLayout({ home }).dispatches;
    seed({ path: join(dir, `${KEY}.json`), text: "{}" });
    chmodSync(dir, 0o000);
    try {
      const refused = unwrapErr(dispatchesImport({ home }));
      const expected = TurnRecordErrors.importUnreadable({
        detail: "EACCES",
        register: "slack-dispatches",
        source: "live/slack/dispatches",
      });
      expect([refused.code, refused.message.startsWith(expected.message.slice(0, -"EACCES".length))]).toEqual([
        "TURN_IMPORT_UNREADABLE",
        true,
      ]);
      expect(refused.message).toContain("EACCES");
    } finally {
      chmodSync(dir, 0o700);
    }
  });
});
