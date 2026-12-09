/**
 * The owner's disk limits setting's retired file, read once for the `machine-disk-limits` register's import: absent
 * reads as no setting, and a file that is there but broken refuses the import rather than reading as no setting.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";
import { DiskLimitSettingStoreErrors } from "../../../../live/machine/diskLimitsErrors.js";
import { readRetiredDiskLimitSetting } from "../../../../live/machine/diskLimitsHomeImport.js";
import { stateHomePaths } from "../../../../stateHome.js";

const SETTING = { holdGb: 31, reclaimGb: 63, version: 1, volumeTotalKib: 976_490_576 };
const SOURCE = join("live", "machine", "disk-limits.json");

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A throwaway home holding `text` at the retired setting path, or nothing when `text` is absent. */
function homeWith({ text }: { text?: string }): string {
  const home = mkdtempSync(join(tmpdir(), "disk-limits-import-"));
  homes.push(home);
  if (text !== undefined) {
    const path = stateHomePaths({ home }).live.machine.diskLimitsJson;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, "utf8");
  }
  return home;
}

describe("readRetiredDiskLimitSetting", () => {
  it("reads a home with no file as no setting", () => {
    expect(unwrap(readRetiredDiskLimitSetting({ home: homeWith({}) }))).toBe(undefined);
  });

  it("imports a whole setting as the register's one document", () => {
    expect(unwrap(readRetiredDiskLimitSetting({ home: homeWith({ text: JSON.stringify(SETTING) }) }))).toEqual({
      setting: SETTING,
      version: 1,
    });
  });

  it("refuses a file that is not JSON, naming the file, rather than putting calculated limits in force", () => {
    const refused = unwrapErr(readRetiredDiskLimitSetting({ home: homeWith({ text: "{torn" }) }));
    expect(refused.code).toBe("SETTING_INVALID");
    expect(refused.message).toContain(SOURCE);
  });

  it("refuses a setting the parser rejects, with every problem it found", () => {
    const value = { ...SETTING, holdGb: 0 };
    expect(unwrapErr(readRetiredDiskLimitSetting({ home: homeWith({ text: JSON.stringify(value) }) }))).toEqual(
      DiskLimitSettingStoreErrors.invalid({
        problems: ["holdGb must be a positive whole number of GB, got 0"],
        source: SOURCE,
      }),
    );
  });
});
