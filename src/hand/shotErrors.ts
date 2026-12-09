/**
 * The picture store's own typed failure (`./shotStore.ts`): a step's picture that could not be read from where
 * it was named, or could not be stored under the home.
 *
 * Its own domain rather than a member of `./errors.ts`'s register union, because it is a fact about a FILE the
 * poster named and the store it is copied into, never about the register: when it fires nothing was appended,
 * and the step waits on the picture.
 */

/** The picture could not be read, was too large, or could not be stored, at the path it names. */
export interface ShotStoreError {
  readonly code: "SHOT_STORE";
  readonly message: string;
  readonly path: string;
  readonly cause?: unknown;
}

/** Why bytes are not the picture a digest names (`./shotStore.ts` `checkedHandShotBytes`). */
export type ShotBytesReason = "not-a-digest" | "out-of-range" | "not-a-png" | "hash-mismatch";

/** Bytes held under a digest that are not the picture it names: a bad name, a bad size, not a PNG, or another hash. */
export interface ShotBytesRefusedError {
  readonly code: "SHOT_BYTES_REFUSED";
  readonly message: string;
  readonly reason: ShotBytesReason;
}

/** Every way the picture store fails. */
export type HandShotError = ShotStoreError | ShotBytesRefusedError;

/**
 * What a refusal of bytes says, per reason.
 *
 * @param reason which check the bytes failed
 * @param byteLength how many bytes were held, named when the size is the reason
 * @param cap the largest picture a step carries
 * @returns the message
 */
function shotBytesMessage({
  reason,
  byteLength,
  cap,
}: {
  reason: ShotBytesReason;
  byteLength: number;
  cap: number;
}): string {
  switch (reason) {
    case "not-a-digest":
      return "is not named by a lowercase-hex SHA-256";
    case "out-of-range":
      return `is ${String(byteLength)} bytes, outside 1 to ${String(cap)}`;
    case "not-a-png":
      return "is not a PNG";
    case "hash-mismatch":
      return "does not hash to its name";
    default: {
      const unhandled: never = reason;
      return unhandled;
    }
  }
}

/** Constructors for {@link HandShotError}. */
export const HandShotErrors = {
  bytesRefused: ({
    reason,
    byteLength,
    cap,
  }: {
    reason: ShotBytesReason;
    byteLength: number;
    cap: number;
  }): ShotBytesRefusedError => ({
    code: "SHOT_BYTES_REFUSED",
    message: shotBytesMessage({ byteLength, cap, reason }),
    reason,
  }),
  shotStore: ({ path, why, cause }: { path: string; why: string; cause?: unknown }): ShotStoreError => ({
    cause,
    code: "SHOT_STORE",
    message: `the step's picture at ${path} ${why} — nothing was posted`,
    path,
  }),
} as const;
