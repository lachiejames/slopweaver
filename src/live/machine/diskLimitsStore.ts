/**
 * Durable I/O for the owner's disk limits setting (`./diskLimits.ts` decides, this only moves bytes): one JSON
 * document at `$SLOPWEAVER_HOME/live/machine/disk-limits.json`.
 *
 * Three read outcomes, not two: missing (no setting — both limits calculated), unreadable and malformed. The last
 * two are never "no setting": a broken file read as absent would put calculated limits in force over a number the
 * owner chose, which is exactly what the file exists to prevent. No lock: the document is one atomic write and the
 * last `set` or `clear` to finish is the one in force.
 */
import { readFileSync, rmSync } from "node:fs";

import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse, safeJsonStringify } from "#lib/safeJson.js";
import { writeFileAtomic } from "#lib/writeAtomic.js";

import { stateHomePaths } from "../../stateHome.js";
import { type DiskLimitSetting, type DiskLimitSettingRead, parseDiskLimitSetting } from "./diskLimits.js";

/** Owner-only, matching the dispatch register beside it. */
const DIR_MODE = 0o700;

/** The setting file exists but could not be read. */
interface DiskLimitSettingUnreadableError {
  readonly code: "SETTING_UNREADABLE";
  readonly message: string;
  readonly path: string;
}

/** The setting file read, but is not a setting. */
interface DiskLimitSettingInvalidError {
  readonly code: "SETTING_INVALID";
  readonly message: string;
  readonly path: string;
}

/** The setting file could not be written. */
interface DiskLimitSettingUnwritableError {
  readonly code: "SETTING_UNWRITABLE";
  readonly message: string;
  readonly path: string;
}

/** The setting file could not be removed. */
interface DiskLimitSettingUnclearableError {
  readonly code: "SETTING_UNCLEARABLE";
  readonly message: string;
  readonly path: string;
}

/** Why the setting could not be read, written or cleared. */
export type DiskLimitSettingStoreError =
  | DiskLimitSettingInvalidError
  | DiskLimitSettingUnclearableError
  | DiskLimitSettingUnreadableError
  | DiskLimitSettingUnwritableError;

/** The {@link DiskLimitSettingStoreError} factory. */
const DiskLimitSettingStoreErrors = {
  invalid: ({ path, problems }: { path: string; problems: readonly string[] }): DiskLimitSettingInvalidError => ({
    code: "SETTING_INVALID",
    message: `the disk limits setting at ${path} is malformed: ${problems.join("; ")}`,
    path,
  }),
  unclearable: ({ path, cause }: { path: string; cause: unknown }): DiskLimitSettingUnclearableError => ({
    code: "SETTING_UNCLEARABLE",
    message: `the disk limits setting at ${path} could not be removed: ${String(cause)}`,
    path,
  }),
  unreadable: ({ path, cause }: { path: string; cause: unknown }): DiskLimitSettingUnreadableError => ({
    code: "SETTING_UNREADABLE",
    message: `the disk limits setting at ${path} could not be read: ${String(cause)}`,
    path,
  }),
  unwritable: ({ path, cause }: { path: string; cause: unknown }): DiskLimitSettingUnwritableError => ({
    code: "SETTING_UNWRITABLE",
    message: `the disk limits setting at ${path} could not be written: ${String(cause)}`,
    path,
  }),
} as const;

/** Whether a thrown filesystem error is "no such file". */
function isMissing({ error }: { error: unknown }): boolean {
  return isRecord(error) && error["code"] === "ENOENT";
}

/**
 * Read the owner's setting.
 *
 * @param home the state home the file lives under
 * @returns no setting, the setting, or why the file could not be trusted
 */
export function readDiskLimitSetting({
  home,
}: {
  home: string;
}): Result<Exclude<DiskLimitSettingRead, { kind: "unreadable" }>, DiskLimitSettingStoreError> {
  const path = stateHomePaths({ home }).live.machine.diskLimitsJson;
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error: unknown) {
    if (isMissing({ error })) {
      return ok({ kind: "absent" });
    }
    return err(DiskLimitSettingStoreErrors.unreadable({ cause: error, path }));
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label: "the disk limits setting", text: raw });
  } catch (error: unknown) {
    return err(DiskLimitSettingStoreErrors.invalid({ path, problems: [`not JSON (${String(error)})`] }));
  }
  const parsed = parseDiskLimitSetting({ value });
  if (parsed.isErr()) {
    return err(DiskLimitSettingStoreErrors.invalid({ path, problems: parsed.error }));
  }
  return ok({ kind: "present", setting: parsed.value });
}

/**
 * What a disk reading hands `resolveDiskLimits`: the setting, or an unreadable one by its message.
 *
 * @param home the state home the file lives under
 * @returns the read, never a thrown error
 */
export function diskLimitSettingRead({ home }: { home: string }): DiskLimitSettingRead {
  const read = readDiskLimitSetting({ home });
  if (read.isErr()) {
    return { kind: "unreadable", message: read.error.message };
  }
  return read.value;
}

/**
 * Replace the owner's setting atomically.
 *
 * @param home the state home the file lives under
 * @param setting the setting to write
 * @returns ok, or why the write failed
 */
export function writeDiskLimitSetting({
  home,
  setting,
}: {
  home: string;
  setting: DiskLimitSetting;
}): Result<void, DiskLimitSettingStoreError> {
  const path = stateHomePaths({ home }).live.machine.diskLimitsJson;
  try {
    writeFileAtomic({
      contents: `${safeJsonStringify({ label: "the disk limits setting", space: 2, value: setting })}\n`,
      dirMode: DIR_MODE,
      path,
    });
  } catch (error: unknown) {
    return err(DiskLimitSettingStoreErrors.unwritable({ cause: error, path }));
  }
  return ok(undefined);
}

/**
 * Remove the owner's setting, so both limits are calculated again.
 *
 * @param home the state home the file lives under
 * @returns `cleared`, `absent` when there was none, or why the removal failed
 */
export function clearDiskLimitSetting({
  home,
}: {
  home: string;
}): Result<"absent" | "cleared", DiskLimitSettingStoreError> {
  const path = stateHomePaths({ home }).live.machine.diskLimitsJson;
  try {
    rmSync(path);
  } catch (error: unknown) {
    if (isMissing({ error })) {
      return ok("absent");
    }
    return err(DiskLimitSettingStoreErrors.unclearable({ cause: error, path }));
  }
  return ok("cleared");
}
