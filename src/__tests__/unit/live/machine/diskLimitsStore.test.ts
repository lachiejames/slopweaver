/**
 * The owner's disk limits setting over the store (`diskLimitsStore.ts`), proven over the in-memory register with the
 * real import and decoder: absent, present and untrusted stay three answers; the retired file is imported once and a
 * later edit to it is ignored; an outage is the typed refusal and never reads the file; a set or clear that loses its
 * compare-and-set is the conflict, returned once and never retried; a clear is a write of `setting: null`.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import { DISK_LIMITS_STORE_SOURCE, DiskLimitSettingStoreErrors } from "../../../../live/machine/diskLimitsErrors.js";
import {
  decodeDiskLimitDocument,
  diskLimitSettingRead,
  readDiskLimitSetting,
} from "../../../../live/machine/diskLimitsStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryDiskLimitPort, racingDiskLimitPort, unavailableDiskLimitPort } from "../../../diskLimitsFake.js";
import { FIXTURE_OUTAGE_REASON, memorySingletonStore } from "../../../singletonRegisterFixture.js";

const SETTING = { holdGb: 31, reclaimGb: 63, version: 1 as const, volumeTotalKib: 482_797_652 };
const OTHER = { holdGb: 20, reclaimGb: 50, version: 1 as const, volumeTotalKib: 482_797_652 };

/** Where the retired file sat, relative to the home, as an import error names it. */
const RETIRED_SOURCE = join("live", "machine", "disk-limits.json");

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "disk-limits-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

const settingPath = (): string => stateHomePaths({ home }).live.machine.diskLimitsJson;

/** Write raw bytes where the retired setting file lived. */
const plant = ({ text }: { text: string }): void => {
  mkdirSync(dirname(settingPath()), { recursive: true });
  writeFileSync(settingPath(), text);
};

describe("readDiskLimitSetting", () => {
  it("reads no row and no retired file as absent, inserting nothing", async () => {
    const store = memorySingletonStore();
    expect(unwrap(await readDiskLimitSetting({ home, limits: memoryDiskLimitPort({ store }) }))).toStrictEqual({
      kind: "absent",
    });
    expect(store.rows.size).toBe(0);
  });

  it("imports the retired file once, and ignores a later edit to it", async () => {
    const store = memorySingletonStore();
    const limits = memoryDiskLimitPort({ store });
    plant({ text: JSON.stringify(SETTING) });

    expect(unwrap(await readDiskLimitSetting({ home, limits }))).toStrictEqual({ kind: "present", setting: SETTING });
    expect(store.rows.get(home)).toStrictEqual({ document: { setting: SETTING, version: 1 }, revision: 1 });

    plant({ text: JSON.stringify(OTHER) });

    expect(unwrap(await readDiskLimitSetting({ home, limits }))).toStrictEqual({ kind: "present", setting: SETTING });
  });

  it("refuses malformed retired JSON as invalid, never absent, and imports nothing", async () => {
    const store = memorySingletonStore();
    plant({ text: "{not json" });

    const error = unwrapErr(await readDiskLimitSetting({ home, limits: memoryDiskLimitPort({ store }) }));

    expect(error.code).toBe("SETTING_INVALID");
    expect(error.message).toContain(`the disk limits setting at ${RETIRED_SOURCE} is malformed: not JSON`);
    expect(store.rows.size).toBe(0);
  });

  it("refuses a retired document that is not a setting, naming the problem", async () => {
    plant({ text: JSON.stringify({ ...SETTING, reclaimGb: 20 }) });

    const error = unwrapErr(await readDiskLimitSetting({ home, limits: memoryDiskLimitPort() }));

    expect(error).toStrictEqual(
      DiskLimitSettingStoreErrors.invalid({
        problems: ["reclaimGb 20 is under holdGb 31: the prune must start before seating holds"],
        source: RETIRED_SOURCE,
      }),
    );
  });

  it("refuses an unreadable retired file as unreadable", async () => {
    plant({ text: JSON.stringify(SETTING) });
    chmodSync(settingPath(), 0o200);

    expect(unwrapErr(await readDiskLimitSetting({ home, limits: memoryDiskLimitPort() })).code).toBe(
      "SETTING_UNREADABLE",
    );
  });

  it("refuses a stored row that is not a document, naming the row", async () => {
    const store = memorySingletonStore();
    store.rows.set(home, { document: { setting: SETTING }, revision: 3 });

    expect(unwrapErr(await readDiskLimitSetting({ home, limits: memoryDiskLimitPort({ store }) }))).toStrictEqual(
      DiskLimitSettingStoreErrors.invalid({
        problems: ["the row is not a { version: 1, setting } document"],
        source: DISK_LIMITS_STORE_SOURCE,
      }),
    );
  });

  it("answers an outage as the typed refusal and never reads the retired file left in place", async () => {
    plant({ text: JSON.stringify(OTHER) });

    expect(unwrapErr(await readDiskLimitSetting({ home, limits: unavailableDiskLimitPort() }))).toStrictEqual(
      DiskLimitSettingStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }),
    );
  });
});

describe("diskLimitSettingRead", () => {
  it("carries an outage as unreadable with its message, never as calculated limits", async () => {
    plant({ text: JSON.stringify(SETTING) });

    expect(await diskLimitSettingRead({ home, limits: unavailableDiskLimitPort() })).toStrictEqual({
      kind: "unreadable",
      message: `the disk limits setting's store could not be opened: ${FIXTURE_OUTAGE_REASON}`,
    });
  });

  it("carries a malformed retired file as unreadable with its message", async () => {
    plant({ text: "[]" });

    expect(await diskLimitSettingRead({ home, limits: memoryDiskLimitPort() })).toStrictEqual({
      kind: "unreadable",
      message: `the disk limits setting at ${RETIRED_SOURCE} is malformed: the disk limits setting is not a JSON object`,
    });
  });
});

describe("DiskLimitPort.set and clear", () => {
  it("sets a setting on an empty store, and reads it back at revision 1", async () => {
    const limits = memoryDiskLimitPort();

    expect(unwrap(await limits.set({ home, setting: SETTING }))).toBe(undefined);
    expect(unwrap(await limits.read({ home }))).toStrictEqual({ revision: 1, setting: SETTING });
  });

  it("replaces an imported setting by one compare-and-set", async () => {
    plant({ text: JSON.stringify(SETTING) });
    const limits = memoryDiskLimitPort();

    unwrap(await limits.set({ home, setting: OTHER }));

    expect(unwrap(await limits.read({ home }))).toStrictEqual({ revision: 2, setting: OTHER });
  });

  it("clears by writing setting: null, and a second clear finds nothing and writes nothing", async () => {
    const store = memorySingletonStore();
    const limits = memoryDiskLimitPort({ store });
    unwrap(await limits.set({ home, setting: SETTING }));

    expect(unwrap(await limits.clear({ home }))).toBe("cleared");
    expect(store.rows.get(home)).toStrictEqual({ document: { setting: null, version: 1 }, revision: 2 });
    expect(unwrap(await readDiskLimitSetting({ home, limits }))).toStrictEqual({ kind: "absent" });

    expect(unwrap(await limits.clear({ home }))).toBe("absent");
    expect(store.rows.get(home)!.revision).toBe(2);
  });

  it("answers clear with nothing to clear as absent", async () => {
    expect(unwrap(await memoryDiskLimitPort().clear({ home }))).toBe("absent");
  });

  it("returns a lost compare-and-set on set as the conflict, once, never retrying it", async () => {
    const store = memorySingletonStore();
    store.rows.set(home, { document: { setting: SETTING, version: 1 }, revision: 1 });
    const racing = racingDiskLimitPort({ store });

    expect(unwrapErr(await racing.port.set({ home, setting: OTHER }))).toStrictEqual(
      DiskLimitSettingStoreErrors.revisionConflict({ expectedRevision: 1 }),
    );
    expect(racing.writes()).toBe(1);
    expect(store.rows.get(home)).toStrictEqual({ document: { setting: SETTING, version: 1 }, revision: 2 });
  });

  it("returns a lost compare-and-set on clear as the conflict, once, never retrying it", async () => {
    const store = memorySingletonStore();
    store.rows.set(home, { document: { setting: SETTING, version: 1 }, revision: 4 });
    const racing = racingDiskLimitPort({ store });

    expect(unwrapErr(await racing.port.clear({ home }))).toStrictEqual(
      DiskLimitSettingStoreErrors.revisionConflict({ expectedRevision: 4 }),
    );
    expect(racing.writes()).toBe(1);
  });

  it("refuses set and clear on an outage, never touching the retired file", async () => {
    plant({ text: JSON.stringify(OTHER) });
    const limits = unavailableDiskLimitPort();
    const outage = DiskLimitSettingStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON });

    expect(unwrapErr(await limits.set({ home, setting: SETTING }))).toStrictEqual(outage);
    expect(unwrapErr(await limits.clear({ home }))).toStrictEqual(outage);
  });
});

describe("decodeDiskLimitDocument", () => {
  it("decodes a null setting as no setting", () => {
    expect(unwrap(decodeDiskLimitDocument({ value: { setting: null, version: 1 } }))).toStrictEqual({
      setting: null,
      version: 1,
    });
  });

  it("refuses a stored setting that does not parse, naming the row", () => {
    const error = unwrapErr(decodeDiskLimitDocument({ value: { setting: { version: 2 }, version: 1 } }));

    expect(error.code).toBe("SETTING_INVALID");
    expect(error.message).toContain(
      `the disk limits setting at ${DISK_LIMITS_STORE_SOURCE} is malformed: version must be 1, got 2`,
    );
  });
});
