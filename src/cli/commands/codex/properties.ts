/** Where `codex review`'s properties come from: `--property` inline, or every entry of `--properties-file`. */
import { readFileSync } from "node:fs";

import type { ReviewProperty } from "../../../codex/types.js";
import { logger } from "../../../lib/logger.js";
import { isRecord } from "../../../lib/parsers.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { EXIT_USAGE } from "../../exitCodes.js";
import type { CodexReviewOptions } from "./core.js";
import { type CodexCommandError, CodexCommandErrors, codexCommandErrorLines } from "./errors.js";

/** What {@link resolveProperties} answers: the properties to review, or why there are none. */
export type PropertiesRead = Result<readonly ReviewProperty[], CodexCommandError>;

/**
 * Validate a parsed properties file.
 *
 * @param parsed the parsed JSON
 * @returns the properties, or why the file was rejected — every invalid entry, once the file's shape is right
 */
export function validatePropertiesFile({ parsed }: { parsed: unknown }): PropertiesRead {
  if (!isRecord(parsed)) {
    return err(CodexCommandErrors.propertiesNotObject());
  }
  const raw = parsed["properties"];
  if (!Array.isArray(raw) || raw.length === 0) {
    return err(CodexCommandErrors.propertiesEmpty());
  }
  const errors: string[] = [];
  const seen = new Set<string>();
  const properties: ReviewProperty[] = [];
  raw.forEach((entry, index) => {
    const id = isRecord(entry) && typeof entry["id"] === "string" ? entry["id"] : "";
    const statement = isRecord(entry) && typeof entry["statement"] === "string" ? entry["statement"] : "";
    if (id.length === 0 || !/^[\w.-]+$/.test(id)) {
      errors.push(`properties[${String(index)}].id must be a path-safe non-empty string`);
    }
    if (statement.trim().length === 0) {
      errors.push(`properties[${String(index)}].statement must be a non-empty string`);
    }
    if (seen.has(id)) {
      errors.push(`properties[${String(index)}].id ${JSON.stringify(id)} is a duplicate — ids identify artifacts`);
    }
    seen.add(id);
    properties.push({ id, statement });
  });
  return errors.length > 0 ? err(CodexCommandErrors.propertiesEntriesInvalid({ reasons: errors })) : ok(properties);
}

/**
 * The properties to review: the inline one, or every entry of the supplied file.
 *
 * @returns the properties, or the {@link CodexCommandError} saying why there are none
 */
export function resolveProperties({ options }: { options: CodexReviewOptions }): PropertiesRead {
  if (options.property !== undefined) {
    return ok([options.property]);
  }
  if (options.propertiesFile === undefined) {
    return err(CodexCommandErrors.noPropertySource());
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(options.propertiesFile, "utf8"));
  } catch (error: unknown) {
    return err(CodexCommandErrors.propertiesFileUnreadable({ cause: error, path: options.propertiesFile }));
  }
  return validatePropertiesFile({ parsed });
}

/**
 * {@link resolveProperties} for the `codex review` shell: the properties, or every line of why there are none
 * logged and the usage exit code returned.
 *
 * @returns the properties to review, or `EXIT_USAGE` once the refusal has been printed
 */
export function propertiesOrExit({ options }: { options: CodexReviewOptions }): readonly ReviewProperty[] | number {
  const properties = resolveProperties({ options });
  if (properties.isOk()) {
    return properties.value;
  }
  for (const line of codexCommandErrorLines({ error: properties.error })) {
    logger.error({ msg: line });
  }
  return EXIT_USAGE;
}
