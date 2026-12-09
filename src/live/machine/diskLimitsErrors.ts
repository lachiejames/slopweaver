/**
 * Why the owner's disk limits setting could not be read, set or cleared — the `machine-disk-limits` singleton
 * register's one failure union (`./diskLimitsStore.ts`).
 *
 * Every one is "not trusted", never "no setting": read as absent, a setting the owner made would be silently replaced
 * by calculated limits, which is exactly what the setting exists to prevent.
 */

/** Where a stored row lives, as an error names it. */
export const DISK_LIMITS_STORE_SOURCE = "store:machine-disk-limits";

/** The retired setting file is there but could not be read during the one-time import. */
export interface DiskLimitSettingUnreadableError {
  readonly code: "SETTING_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** The retired file, or the stored row, read but is not a setting. */
export interface DiskLimitSettingInvalidError {
  readonly code: "SETTING_INVALID";
  readonly message: string;
  readonly source: string;
}

/** The store could not be selected, reached or queried. */
export interface DiskLimitSettingStoreUnavailableError {
  readonly code: "SETTING_STORE_UNAVAILABLE";
  readonly message: string;
}

/** Another `set` or `clear` moved the setting between this run's read and its write. */
export interface DiskLimitSettingRevisionConflictError {
  readonly code: "SETTING_REVISION_CONFLICT";
  readonly message: string;
  /** 0 when this run expected no row at all. */
  readonly expectedRevision: number;
}

/** Why the setting could not be read, set or cleared. */
export type DiskLimitSettingStoreError =
  | DiskLimitSettingInvalidError
  | DiskLimitSettingRevisionConflictError
  | DiskLimitSettingStoreUnavailableError
  | DiskLimitSettingUnreadableError;

/** The {@link DiskLimitSettingStoreError} factory. */
export const DiskLimitSettingStoreErrors = {
  invalid: ({ source, problems }: { source: string; problems: readonly string[] }): DiskLimitSettingInvalidError => ({
    code: "SETTING_INVALID",
    message: `the disk limits setting at ${source} is malformed: ${problems.join("; ")}`,
    source,
  }),
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): DiskLimitSettingRevisionConflictError => ({
    code: "SETTING_REVISION_CONFLICT",
    expectedRevision,
    message:
      "the disk limits setting changed while this run read it — another set or clear landed first and stands; " +
      "re-run to judge against it",
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): DiskLimitSettingStoreUnavailableError => ({
    code: "SETTING_STORE_UNAVAILABLE",
    message: `the disk limits setting's store could not ${doing}: ${reason}`,
  }),
  unreadable: ({ source, detail }: { source: string; detail: string }): DiskLimitSettingUnreadableError => ({
    code: "SETTING_UNREADABLE",
    message: `the disk limits setting at ${source} could not be read: ${detail}`,
    source,
  }),
} as const;
