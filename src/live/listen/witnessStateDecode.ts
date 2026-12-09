/**
 * The witnessed-thread snapshot's decoder — the schema both the stored row and the retired file are read through, so
 * the two cannot disagree about what a valid snapshot is. Pure.
 */
import { z } from "zod";

import { parseJson } from "#lib/jsonParse.js";
import { err, ok, type Result } from "#lib/result.js";

import { type WitnessStateError, WitnessStateErrors } from "./witnessErrors.js";
import type { WitnessState } from "./witnessState.js";

// Both watches are optional fields so a snapshot written before the own watch existed (every row carrying
// `witnessUserId`) parses unchanged; a row carrying NEITHER watches nothing and is refused as malformed.
const witnessThreadSchema = z
  .strictObject({
    channel: z.string().min(1),
    dayCounts: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.number().int().nonnegative()),
    lastObservedTs: z.string().min(1),
    ownTaggedTs: z.string().min(1).optional(),
    threadTs: z.string().min(1),
    witnessUserId: z.string().min(1).optional(),
  })
  .refine((thread) => thread.witnessUserId !== undefined || thread.ownTaggedTs !== undefined, {
    message: "a witnessed thread names a peer bot (witnessUserId) or this bot's own tag (ownTaggedTs)",
  });

const witnessStateSchema = z.strictObject({
  threads: z.record(z.string(), witnessThreadSchema),
  version: z.literal(1),
});

/**
 * Decode an already-parsed snapshot. Pure.
 *
 * @param source where the value came from, for the error
 * @param value the parsed JSON
 * @returns the snapshot, or why it is malformed
 */
export function decodeWitnessState({
  source,
  value,
}: {
  source: string;
  value: unknown;
}): Result<WitnessState, WitnessStateError> {
  const parsed = witnessStateSchema.safeParse(value);
  if (!parsed.success) {
    return err(
      WitnessStateErrors.malformed({ path: source, why: parsed.error.issues.map((issue) => issue.message).join("; ") }),
    );
  }
  return ok(parsed.data);
}

/**
 * Decode a snapshot's bytes. Pure.
 *
 * @param path where the bytes came from, for the error
 * @param text the file's contents
 * @returns the snapshot, or why it is malformed
 */
export function parseWitnessState({
  path,
  text,
}: {
  path: string;
  text: string;
}): Result<WitnessState, WitnessStateError> {
  const decoded = parseJson({ text });
  if (decoded.isErr()) {
    return err(WitnessStateErrors.malformed({ path, why: "not JSON" }));
  }
  return decodeWitnessState({ source: path, value: decoded.value });
}
