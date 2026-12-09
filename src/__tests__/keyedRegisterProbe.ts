/**
 * A probe domain over the per-key register (`src/store/keyedRegister.ts`) for its own tests, unit and integration: a
 * document type, an error union with its factory, a decoder, and a read of an old directory — the four things every
 * real domain hands the adapter. Its old directory is `<home>/probe/<key>.json`.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { err, ok, type Result } from "../lib/result.js";
import type { KeyedImportRecord, KeyedRegisterErrorFactories } from "../store/keyedRegister.js";
import type { ImportSource } from "../store/registerImport.js";

/** The probe domain's document. */
export interface Probe {
  readonly name: string;
  readonly sessionId?: string;
  readonly retiredAtIso?: string | null;
}

/** The probe domain's failures, one per factory. */
export type ProbeError =
  | { readonly code: "PROBE_STORE_UNAVAILABLE"; readonly message: string }
  | { readonly code: "PROBE_REVISION_CONFLICT"; readonly message: string; readonly key: string }
  | { readonly code: "PROBE_ALREADY_EXISTS"; readonly message: string; readonly key: string }
  | { readonly code: "PROBE_INVALID"; readonly message: string; readonly key: string }
  | { readonly code: "PROBE_IMPORT_UNREADABLE"; readonly message: string; readonly source: string };

/** The probe domain's factory, as the adapter is handed it. */
export const ProbeErrors: KeyedRegisterErrorFactories<ProbeError> = {
  alreadyExists: ({ key }) => ({ code: "PROBE_ALREADY_EXISTS", key, message: `${key} already exists` }),
  importUnreadable: ({ source, detail }) => ({
    code: "PROBE_IMPORT_UNREADABLE",
    message: `${source}: ${detail}`,
    source,
  }),
  invalid: ({ key, detail }) => ({ code: "PROBE_INVALID", key, message: `${key}: ${detail}` }),
  revisionConflict: ({ key, expectedRevision }) => ({
    code: "PROBE_REVISION_CONFLICT",
    key,
    message: `${key} moved past revision ${String(expectedRevision)}`,
  }),
  storeUnavailable: ({ doing, reason }) => ({
    code: "PROBE_STORE_UNAVAILABLE",
    message: `the store could not ${doing}: ${reason}`,
  }),
};

/**
 * Write one file of the probe's old directory.
 *
 * @param home the throwaway home
 * @param name the file name, `<key>.json`
 * @param text its whole contents
 */
export function writeProbeFile({ home, name, text }: { home: string; name: string; text: string }): void {
  mkdirSync(join(home, "probe"), { recursive: true });
  writeFileSync(join(home, "probe", name), text, "utf8");
}

/**
 * The probe domain's read of its old directory: one record per `<key>.json`, parsed; a file that is not JSON refuses.
 *
 * @param home the home whose directory is read
 * @returns the records, `absent` when there is no directory, or the refusal naming the file
 */
export function readProbeDirectory({ home }: { home: string }): Result<ImportSource<KeyedImportRecord>, ProbeError> {
  const directory = join(home, "probe");
  let names: string[];
  try {
    names = readdirSync(directory).toSorted();
  } catch {
    return ok({ state: "absent" });
  }
  const records: KeyedImportRecord[] = [];
  for (const name of names) {
    try {
      records.push({
        key: name.replace(/\.json$/u, ""),
        value: JSON.parse(readFileSync(join(directory, name), "utf8")),
      });
    } catch {
      return err(ProbeErrors.importUnreadable({ detail: "is not JSON", source: `probe/${name}` }));
    }
  }
  return ok({ records, state: "present" });
}

/**
 * The probe domain's decoder: a document is an object carrying a string `name`.
 *
 * @param key the row's key, named in the refusal
 * @param value the stored document
 * @returns the probe, or `PROBE_INVALID`
 */
export function decodeProbe({ key, value }: { key: string; value: unknown }): Result<Probe, ProbeError> {
  if (typeof value !== "object" || value === null) {
    return err(ProbeErrors.invalid({ detail: "carries no name", key }));
  }
  const name: unknown = Reflect.get(value, "name");
  if (typeof name !== "string") {
    return err(ProbeErrors.invalid({ detail: "carries no name", key }));
  }
  const sessionId: unknown = Reflect.get(value, "sessionId");
  const retiredAtIso: unknown = Reflect.get(value, "retiredAtIso");
  return ok({
    name,
    ...(typeof sessionId === "string" ? { sessionId } : {}),
    ...(typeof retiredAtIso === "string" || retiredAtIso === null ? { retiredAtIso } : {}),
  });
}
