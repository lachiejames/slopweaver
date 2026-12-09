/**
 * A hand-step register port for tests, kept in the test home's old `hand-steps/steps.jsonl` and retirement sidecar —
 * a seam, not a mock: it runs the same pure decisions the store port does, over the same line shape, so a test that
 * writes a fixture register into its home and drives a verb reads exactly what it wrote, and a test that asserts on
 * what a verb appended reads the file back. The pictures a write decided are kept where the old checkout kept them,
 * read back with {@link fileHandShot}, and refused exactly as the store refuses a digest held with other bytes.
 *
 * Production never reaches the old files through this: `src/hand/registerStore.ts` is the only production port, and
 * it reads them once, for its import.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { err, ok, type Result } from "#lib/result.js";

import { HandStepErrors } from "../hand/errors.js";
import { handHomeFilePaths, homeFileHandRegisterOf } from "../hand/registerHomeFiles.js";
import type { HandRegisterDecision, HandRegisterPort, HandShotWrite } from "../hand/registerPort.js";
import { handShotPath } from "../hand/shotStore.js";
import type { StoredHandRegister } from "../hand/storedRegister.js";

/**
 * One file's bytes, or null when it is absent.
 *
 * @param path the file
 * @returns its bytes, or null
 */
function bytesOrNull({ path }: { path: string }): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

/**
 * The register as the test home's files hold it.
 *
 * @param home the test home
 * @returns every line, numbered as the file numbers it, and every retirement
 */
export function fileStoredHandRegister({ home }: { home: string }): StoredHandRegister {
  const paths = handHomeFilePaths({ home });
  const homeFiles = homeFileHandRegisterOf({
    register: bytesOrNull({ path: paths.register }),
    sidecar: bytesOrNull({ path: paths.sidecar }),
  });
  if (homeFiles.state === "absent") {
    return { lines: [], retirements: [] };
  }
  return {
    lines: homeFiles.records.flatMap((record) =>
      record.kind === "line" ? [{ line: record.line, lineNumber: record.lineNumber }] : [],
    ),
    retirements: homeFiles.records.flatMap((record) => (record.kind === "retirement" ? [record.body] : [])),
  };
}

/**
 * Append whole lines to a file, separating them from a last line that carries no newline.
 *
 * @param path the file
 * @param lines the lines to append
 */
function appendWholeLines({ path, lines }: { path: string; lines: readonly string[] }): void {
  if (lines.length === 0) {
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  const held = bytesOrNull({ path });
  const separator = held !== null && held.length > 0 && held[held.length - 1] !== 0x0a ? "\n" : "";
  appendFileSync(path, `${separator}${lines.map((line) => `${line}\n`).join("")}`);
}

/**
 * A picture the test port recorded, read back by its digest, or `null` when it recorded none under it.
 *
 * @param home the test home
 * @param sha256 the picture's name
 * @returns its bytes, or null
 */
export function fileHandShot({ home, sha256 }: { home: string; sha256: string }): Buffer | null {
  return bytesOrNull({ path: handShotPath({ home, sha256 }) });
}

/**
 * The digest of the first picture a write offers that the test home already holds with other bytes — the store's
 * corruption refusal, judged before anything is written — or `undefined` when every one is new or an exact copy.
 *
 * @param home the test home
 * @param shots the pictures a write decided
 * @returns the corrupt digest, or `undefined`
 */
function heldDifferently({ home, shots }: { home: string; shots: readonly HandShotWrite[] }): string | undefined {
  return shots.find(({ sha256, body }) => {
    const held = fileHandShot({ home, sha256 });
    return held !== null && !held.equals(body);
  })?.sha256;
}

/**
 * Record a write's pictures under the test home, owner-only, where the test reads them back with
 * {@link fileHandShot}.
 *
 * @param home the test home
 * @param shots the pictures a write decided
 */
function writeShots({ home, shots }: { home: string; shots: readonly HandShotWrite[] }): void {
  for (const { sha256, body } of shots) {
    const path = handShotPath({ home, sha256 });
    mkdirSync(dirname(path), { mode: 0o700, recursive: true });
    writeFileSync(path, body, { mode: 0o600 });
  }
}

/**
 * A port over the test home's own files: reads them whole, and appends what a write decided — its pictures too, all
 * or nothing, the way the store's one transaction records them.
 *
 * @returns the port
 */
export function fileHandRegister(): HandRegisterPort {
  return {
    commit: async <Answer, E>({ home, decide }: { home: string; decide: HandRegisterDecision<Answer, E> }) => {
      const decided = decide(fileStoredHandRegister({ home }));
      if (decided.isErr()) {
        return err(decided.error);
      }
      const corrupt = heldDifferently({ home, shots: decided.value.shots });
      if (corrupt !== undefined) {
        return err(HandStepErrors.registerShotCorrupt({ sha256: corrupt }));
      }
      const paths = handHomeFilePaths({ home });
      appendWholeLines({ lines: decided.value.lines, path: paths.register });
      appendWholeLines({ lines: decided.value.retirements, path: paths.sidecar });
      writeShots({ home, shots: decided.value.shots });
      return ok(decided.value.answer);
    },
    read: async ({ home }) => ok(fileStoredHandRegister({ home })),
  };
}

/**
 * A port whose store is down: every read and write refuses — a write carrying a picture included, which records
 * neither — so a test proves a caller never reads an outage as an empty register.
 *
 * @returns the port
 */
export function unavailableHandRegister(): HandRegisterPort {
  const refusal = (): Result<never, ReturnType<typeof HandStepErrors.registerStoreUnavailable>> =>
    err(HandStepErrors.registerStoreUnavailable({ doing: "be opened", reason: "the test store is down" }));
  return {
    commit: async () => refusal(),
    read: async () => refusal(),
  };
}
