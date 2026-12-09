/**
 * The owner's disk limits setting in the store (`./diskLimits.ts` decides, this only reads and writes): the
 * `machine-disk-limits` row of `singleton_register` (`../../store/singletonRegister.ts`), a document
 * `{ version: 1, setting }` whose `setting` is `null` when there is none.
 *
 * ## Absent, present, untrusted
 *
 * Three read outcomes, not two. No row (and no retired file to import) and a row whose `setting` is `null` are both
 * "no setting" — both limits calculated. A row that will not decode, a retired file that will not import, and a store
 * that cannot be reached are never "no setting": read as absent, they would put calculated limits in force over a
 * number the owner chose, which is exactly what the setting exists to prevent.
 *
 * ## Imported once
 *
 * With no row, the retired `live/machine/disk-limits.json` is imported ONCE (`./diskLimitsHomeImport.ts`); from then
 * on a hand edit of that file is ignored, the documented upgrade boundary.
 *
 * ## Set and clear: one read, one compare-and-set, never retried
 *
 * `set` writes the owner's numbers and `clear` writes `setting: null` (a clear is a write, never a delete). Each pins
 * to the revision it read; a conflict means another `set` or `clear` landed first, and it stands —
 * `SETTING_REVISION_CONFLICT`, never a retry over it.
 */
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import {
  productionSingletonRegisterSeams,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../../store/singletonRegister.js";
import { type DiskLimitSetting, type DiskLimitSettingRead, parseDiskLimitSetting } from "./diskLimits.js";
import {
  DISK_LIMITS_STORE_SOURCE,
  type DiskLimitSettingStoreError,
  DiskLimitSettingStoreErrors,
} from "./diskLimitsErrors.js";
import { readRetiredDiskLimitSetting } from "./diskLimitsHomeImport.js";

/** The register's document: the setting, or `null` when the owner has none. */
export interface DiskLimitDocument {
  readonly version: 1;
  readonly setting: DiskLimitSetting | null;
}

/** The setting as it stands, and the revision a writer pins to (`undefined` when no row backs it). */
interface DiskLimitSnapshot {
  readonly setting: DiskLimitSetting | null;
  readonly revision: number | undefined;
}

/** The one door every reader and writer of the owner's disk limits setting goes through. */
export interface DiskLimitPort {
  readonly read: (request: { readonly home: string }) => Promise<Result<DiskLimitSnapshot, DiskLimitSettingStoreError>>;
  /** Record the owner's setting: one read, one compare-and-set, never retried. */
  readonly set: (request: {
    readonly home: string;
    readonly setting: DiskLimitSetting;
  }) => Promise<Result<void, DiskLimitSettingStoreError>>;
  /**
   * Remove the owner's setting, so both limits are calculated again: `absent` when there was none (nothing is
   * written), `cleared` after one compare-and-set to `setting: null`.
   */
  readonly clear: (request: {
    readonly home: string;
  }) => Promise<Result<"absent" | "cleared", DiskLimitSettingStoreError>>;
}

/** The register seams the port runs over. */
export type DiskLimitSeams = SingletonRegisterSeams<DiskLimitDocument, DiskLimitSettingStoreError>;

/**
 * Decode a stored document.
 *
 * @param value the stored `jsonb`
 * @returns the document, or `SETTING_INVALID` naming the row
 */
export function decodeDiskLimitDocument({
  value,
}: {
  value: unknown;
}): Result<DiskLimitDocument, DiskLimitSettingStoreError> {
  if (!isRecord(value) || value["version"] !== 1 || !("setting" in value)) {
    return err(
      DiskLimitSettingStoreErrors.invalid({
        problems: ["the row is not a { version: 1, setting } document"],
        source: DISK_LIMITS_STORE_SOURCE,
      }),
    );
  }
  if (value["setting"] === null) {
    return ok({ setting: null, version: 1 });
  }
  const parsed = parseDiskLimitSetting({ value: value["setting"] });
  if (parsed.isErr()) {
    return err(DiskLimitSettingStoreErrors.invalid({ problems: parsed.error, source: DISK_LIMITS_STORE_SOURCE }));
  }
  return ok({ setting: parsed.value, version: 1 });
}

/**
 * The register seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function diskLimitDomainSeams(): Omit<DiskLimitSeams, "connect"> {
  return {
    decodeStored: decodeDiskLimitDocument,
    errors: {
      revisionConflict: DiskLimitSettingStoreErrors.revisionConflict,
      storeUnavailable: DiskLimitSettingStoreErrors.storeUnavailable,
    },
    readImport: readRetiredDiskLimitSetting,
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function diskLimitPortOver({
  register,
}: {
  register: SingletonRegisterOperations<DiskLimitDocument, DiskLimitSettingStoreError>;
}): DiskLimitPort {
  const read: DiskLimitPort["read"] = async ({ home }) =>
    (await register.read({ home })).map((snapshot) => {
      if (snapshot.document === undefined || snapshot.revision === null) {
        return { revision: undefined, setting: null };
      }
      return { revision: snapshot.revision, setting: snapshot.document.setting };
    });
  const write = async ({
    home,
    revision,
    setting,
  }: {
    home: string;
    revision: number | undefined;
    setting: DiskLimitSetting | null;
  }): Promise<Result<void, DiskLimitSettingStoreError>> => {
    let expectedRevision: number | null = null;
    if (revision !== undefined) {
      expectedRevision = revision;
    }
    const written = await register.compareAndSet({ document: { setting, version: 1 }, expectedRevision, home });
    return written.map(() => undefined);
  };
  return {
    clear: async ({ home }) => {
      const current = await read({ home });
      if (current.isErr()) {
        return err(current.error);
      }
      if (current.value.setting === null) {
        return ok("absent");
      }
      return (await write({ home, revision: current.value.revision, setting: null })).map(() => "cleared" as const);
    },
    read,
    set: async ({ home, setting }) => {
      const current = await read({ home });
      if (current.isErr()) {
        return err(current.error);
      }
      return write({ home, revision: current.value.revision, setting });
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port `machine disk-limits`, every disk reading and the worktree prune are handed
 */
export function diskLimitPort(): DiskLimitPort {
  return diskLimitPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...diskLimitDomainSeams(), id: "machine-disk-limits" }),
    }),
  });
}

/**
 * Read the owner's setting.
 *
 * @param limits the setting's port
 * @param home the state home the setting belongs to
 * @returns no setting, the setting, or why it could not be trusted
 */
export async function readDiskLimitSetting({
  limits,
  home,
}: {
  limits: DiskLimitPort;
  home: string;
}): Promise<Result<Exclude<DiskLimitSettingRead, { kind: "unreadable" }>, DiskLimitSettingStoreError>> {
  return (await limits.read({ home })).map((snapshot) =>
    snapshot.setting === null ? { kind: "absent" } : { kind: "present", setting: snapshot.setting },
  );
}

/**
 * What a disk reading hands `resolveDiskLimits`: the setting, or an untrusted one — a store outage included — by its
 * message.
 *
 * @param limits the setting's port
 * @param home the state home the setting belongs to
 * @returns the read, never a thrown error
 */
export async function diskLimitSettingRead({
  limits,
  home,
}: {
  limits: DiskLimitPort;
  home: string;
}): Promise<DiskLimitSettingRead> {
  const read = await readDiskLimitSetting({ home, limits });
  if (read.isErr()) {
    return { kind: "unreadable", message: read.error.message };
  }
  return read.value;
}
