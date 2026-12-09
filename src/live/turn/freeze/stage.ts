/**
 * STAGE one ask's turn records out of the store, into a scratch directory in the retired `live/slack/` layout — the
 * export half of `turn freeze`.
 *
 * The fixture format is unchanged by the move into the store: a committed fixture is that layout, a replay
 * materialises it as a home, and the store imports it once through the production import. So a freeze writes the same
 * layout back out of the rows, and everything downstream of the staging — the windowing (`./window.ts`), the
 * collection and the redaction — reads the staged files exactly as it read the live ones, with no store-aware code.
 *
 * What is staged is what a freeze ever carried: the dispatch record, the turn marker, the review record, every stored
 * verdict and reviewed-answer snapshot, the checkpoint log and its drafts, and each detective wave's record. A verdict
 * still waiting in the ask's drop is ingested first, so a freeze cut while a reviewer had just written sees it.
 */
import { err, ok, type Result } from "#lib/result.js";

import { safeJsonStringify } from "../../../lib/safeJson.js";
import { writeFileAtomic } from "../../../lib/writeAtomic.js";
import type { AskIdentity } from "../../ask/identity.js";
import type { TurnRecordPorts } from "../ports.js";
import { ingestWaitingVerdict } from "../reviewStore.js";
import type { TurnRecordError } from "../turnRecordErrors.js";
import { retiredTurnLayout } from "../turnRecordHomeImport.js";
import { askKeyOf } from "../turnRecordStore.js";
import type { AskFileKey } from "./plan.js";

/** One staged file: where under the staging root, and its text. */
interface StagedFile {
  readonly path: string;
  readonly text: string;
}

/**
 * A stored JSON document as the file it was.
 *
 * @param value the document
 * @param label what it is, named if it would not serialise
 * @returns its pretty-printed text
 */
function jsonText({ value, label }: { value: unknown; label: string }): string {
  return `${safeJsonStringify({ label, space: 2, value })}\n`;
}

/**
 * The ask's single-document records: the dispatch record, the turn marker and the review record. A record that will
 * not decode is left out and named, as the freeze leaves out a file it cannot carry.
 *
 * @param identity the ask
 * @param home the live home whose store holds the rows
 * @param into the staging root
 * @param turnRecords the turn record ports
 * @param skipped collects a line per record left out
 * @returns the files, or the outage
 */
async function documentFiles({
  identity,
  home,
  into,
  turnRecords,
  skipped,
}: {
  identity: AskIdentity;
  home: string;
  into: string;
  turnRecords: TurnRecordPorts;
  skipped: string[];
}): Promise<Result<readonly StagedFile[], TurnRecordError>> {
  const layout = retiredTurnLayout({ home: into });
  const key = askKeyOf({ identity });
  const reads = [
    { path: `${layout.dispatches}/${key}.json`, read: await turnRecords.dispatches.read({ home, identity }) },
    { path: `${layout.turnMarkers}/${key}.json`, read: await turnRecords.markers.read({ home, identity }) },
    { path: `${layout.reviews}/${key}/record.json`, read: await turnRecords.reviews.readRecord({ home, identity }) },
  ];
  const files: StagedFile[] = [];
  for (const { path, read } of reads) {
    if (read.isErr()) {
      if (read.error.code !== "TURN_RECORD_INVALID" && read.error.code !== "TURN_RECORD_STALE_VERSION") {
        return err(read.error);
      }
      skipped.push(`${read.error.message} — not frozen`);
      continue;
    }
    if (read.value !== undefined) {
      files.push({ path, text: jsonText({ label: "frozen turn record", value: read.value.document }) });
    }
  }
  return ok(files);
}

/**
 * The ask's listed records: every verdict and reviewed answer, the checkpoint log and drafts, every wave record.
 *
 * @param identity the ask
 * @param home the live home whose store holds the rows
 * @param into the staging root
 * @param turnRecords the turn record ports
 * @returns the files, or the outage
 */
async function listedFiles({
  identity,
  home,
  into,
  turnRecords,
}: {
  identity: AskIdentity;
  home: string;
  into: string;
  turnRecords: TurnRecordPorts;
}): Promise<Result<readonly StagedFile[], TurnRecordError>> {
  const layout = retiredTurnLayout({ home: into });
  const askKey = askKeyOf({ identity });
  const reviewDir = `${layout.reviews}/${askKey}`;
  const checkpointDir = `${layout.checkpoints}/${askKey}`;
  const verdicts = await turnRecords.reviews.verdicts({ askKey, home });
  if (verdicts.isErr()) {
    return err(verdicts.error);
  }
  const answers = await turnRecords.reviews.reviewedAnswers({ askKey, home });
  if (answers.isErr()) {
    return err(answers.error);
  }
  const log = await turnRecords.checkpoints.logText({ home, identity });
  if (log.isErr()) {
    return err(log.error);
  }
  const drafts = await turnRecords.checkpoints.drafts({ home, identity });
  if (drafts.isErr()) {
    return err(drafts.error);
  }
  const waves = await turnRecords.detectiveWaves.listForAsk({ home, identity });
  if (waves.isErr()) {
    return err(waves.error);
  }
  return ok([
    ...verdicts.value.map((file) => ({ path: `${reviewDir}/${file.fileName}`, text: file.document })),
    ...answers.value.map((file) => ({
      path: `${reviewDir}/${file.fileName}`,
      text: jsonText({ label: "frozen reviewed answer", value: file.document }),
    })),
    ...(log.value.text === "" ? [] : [{ path: `${checkpointDir}/log.jsonl`, text: log.value.text }]),
    ...drafts.value.map((draft) => ({ path: `${checkpointDir}/${draft.fileName}`, text: draft.text })),
    ...waves.value.map((wave) => ({
      path: `${layout.detectives}/${askKey}/${wave.waveName}/wave.json`,
      text: jsonText({ label: "frozen wave record", value: wave.wave }),
    })),
  ]);
}

/**
 * Stage one ask's turn records into `into`, in the retired layout.
 *
 * @param askIdentity the ask being frozen
 * @param home the live home whose store holds the rows (and whose drop may hold a waiting verdict)
 * @param into the staging root — a scratch directory the caller removes
 * @param turnRecords the turn record ports
 * @param skipped collects a line per record that will not decode, for the manifest to state
 * @returns nothing once staged, or the store's refusal
 */
export async function stageTurnRecords({
  askIdentity,
  home,
  into,
  turnRecords,
  skipped,
}: {
  askIdentity: AskFileKey;
  home: string;
  into: string;
  turnRecords: TurnRecordPorts;
  skipped: string[];
}): Promise<Result<void, TurnRecordError>> {
  // The ports key by channel and message alone; the thread is never part of a key, so the message stands in for it.
  const identity: AskIdentity = { ...askIdentity, threadTs: askIdentity.messageTs };
  const ingested = await ingestWaitingVerdict({ askIdentity: identity, home, turnRecords });
  if (ingested.isErr()) {
    return err(ingested.error);
  }
  const documents = await documentFiles({ home, identity, into, skipped, turnRecords });
  if (documents.isErr()) {
    return err(documents.error);
  }
  const listed = await listedFiles({ home, identity, into, turnRecords });
  if (listed.isErr()) {
    return err(listed.error);
  }
  for (const file of [...documents.value, ...listed.value]) {
    writeFileAtomic({ contents: file.text, path: file.path });
  }
  return ok(undefined);
}
