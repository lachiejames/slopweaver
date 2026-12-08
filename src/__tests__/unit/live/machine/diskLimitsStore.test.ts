/**
 * `diskLimitsStore.ts` over a real temporary home: absent, present, malformed and unreadable stay four different
 * answers, a write reads back exactly with owner-only modes, and a clear says whether there was anything to clear.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import {
  clearDiskLimitSetting,
  diskLimitSettingRead,
  readDiskLimitSetting,
  writeDiskLimitSetting,
} from "../../../../live/machine/diskLimitsStore.js";
import { stateHomePaths } from "../../../../stateHome.js";

const SETTING = { holdGb: 31, reclaimGb: 63, version: 1 as const, volumeTotalKib: 482_797_652 };

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "disk-limits-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

const settingPath = (): string => stateHomePaths({ home }).live.machine.diskLimitsJson;

/** Write raw bytes where the setting lives. */
const plant = ({ text }: { text: string }): void => {
  mkdirSync(dirname(settingPath()), { recursive: true });
  writeFileSync(settingPath(), text);
};

describe("readDiskLimitSetting", () => {
  it("reads no setting as absent", () => {
    expect(unwrap(readDiskLimitSetting({ home }))).toStrictEqual({ kind: "absent" });
  });

  it("round-trips a written setting with owner-only modes", () => {
    expect(writeDiskLimitSetting({ home, setting: SETTING }).isOk()).toBe(true);
    expect(unwrap(readDiskLimitSetting({ home }))).toStrictEqual({ kind: "present", setting: SETTING });
    expect(statSync(dirname(settingPath())).mode & 0o777).toBe(0o700);
  });

  it("refuses malformed JSON as invalid, never absent", () => {
    plant({ text: "{not json" });
    expect(unwrapErr(readDiskLimitSetting({ home })).code).toBe("SETTING_INVALID");
  });

  it("refuses a document that is not a setting, naming the problem", () => {
    plant({ text: JSON.stringify({ ...SETTING, reclaimGb: 20 }) });
    const error = unwrapErr(readDiskLimitSetting({ home }));
    expect(error.code).toBe("SETTING_INVALID");
    expect(error.message).toContain("reclaimGb 20 is under holdGb 31");
  });

  it("refuses an unreadable file as unreadable", () => {
    plant({ text: JSON.stringify(SETTING) });
    chmodSync(settingPath(), 0o200);
    expect(unwrapErr(readDiskLimitSetting({ home })).code).toBe("SETTING_UNREADABLE");
  });
});

describe("diskLimitSettingRead", () => {
  it("carries a malformed setting as unreadable with its message", () => {
    plant({ text: "[]" });
    expect(diskLimitSettingRead({ home })).toStrictEqual({
      kind: "unreadable",
      message: `the disk limits setting at ${settingPath()} is malformed: the disk limits setting is not a JSON object`,
    });
  });
});

describe("clearDiskLimitSetting", () => {
  it("clears a present setting, then reads absent", () => {
    unwrap(writeDiskLimitSetting({ home, setting: SETTING }));
    expect(unwrap(clearDiskLimitSetting({ home }))).toBe("cleared");
    expect(unwrap(readDiskLimitSetting({ home }))).toStrictEqual({ kind: "absent" });
  });

  it("says absent when there was nothing to clear", () => {
    expect(unwrap(clearDiskLimitSetting({ home }))).toBe("absent");
  });
});
