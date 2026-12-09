/**
 * The owner's disk limits setting's retired home file, read ONCE by the store's import and never again:
 * `$SLOPWEAVER_HOME/live/machine/disk-limits.json`.
 *
 * This is the only module that names that path. A file that is there and will not read, or reads as something other
 * than a setting, refuses the import naming the file: imported as "no setting", a broken file would put calculated
 * limits in force over numbers the owner chose.
 */
import { relative } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { readStrictFileIfPresent } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import { stateHomePaths } from "../../stateHome.js";
import { parseDiskLimitSetting } from "./diskLimits.js";
import { type DiskLimitSettingStoreError, DiskLimitSettingStoreErrors } from "./diskLimitsErrors.js";
import type { DiskLimitDocument } from "./diskLimitsStore.js";

/**
 * The retired setting file, as the one document the `machine-disk-limits` register imports.
 *
 * @param home the Slopweaver home
 * @returns the document, `undefined` when no file is there, or why the file would not read
 */
export function readRetiredDiskLimitSetting({
  home,
}: {
  home: string;
}): Result<DiskLimitDocument | undefined, DiskLimitSettingStoreError> {
  const path = stateHomePaths({ home }).live.machine.diskLimitsJson;
  const source = relative(home, path);
  const read = readStrictFileIfPresent({ operation: "read the retired disk limits setting", path });
  if (read.isErr()) {
    return err(DiskLimitSettingStoreErrors.unreadable({ detail: read.error.message, source }));
  }
  if (read.value === null) {
    return ok(undefined);
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label: "the retired disk limits setting", text: read.value });
  } catch (cause) {
    return err(
      DiskLimitSettingStoreErrors.invalid({ problems: [`not JSON (${errorMessage({ error: cause })})`], source }),
    );
  }
  const parsed = parseDiskLimitSetting({ value });
  if (parsed.isErr()) {
    return err(DiskLimitSettingStoreErrors.invalid({ problems: parsed.error, source }));
  }
  return ok({ setting: parsed.value, version: 1 });
}
