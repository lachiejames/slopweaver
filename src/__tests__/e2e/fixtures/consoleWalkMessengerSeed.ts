/**
 * The sent-attachments walk's seed: one typed conversation in which the owner sent a picture and a text file with a
 * line of words, and the voice answered, so the Messenger's history draws a finished owner bubble that carried files.
 * Split from `./consoleWalkSeeds.ts`, whose verb runner it uses.
 *
 * Both files are kept by the real `talk attach`, so each sits where the store keeps it and its receipt names that path.
 * The conversation is written by the real `talk transcript`, the verb the console's transcript route runs. The owner's
 * message is the words, a blank line, then one line per file in the shape the composer appends
 * (`site/lib/messengerAttachment.ts` `messengerAttachmentLine`, round-tripped against this reader by
 * `site/__tests__/unit/sentMessengerAttachment.test.ts`); spelled here because this tree cannot import the site's.
 * The thread is then read back through `talk thread --json`, the read the page draws its history from, and the seed
 * refuses unless the owner's message is there word for word.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { safeJsonParse } from "../../../lib/safeJson.js";
import { REPOSITORY_ROOT } from "./consoleSeed.js";
import { runVerb, type WalkSeedTarget } from "./consoleWalkSeeds.js";

/** The synthetic conversation's call id. */
const CALL = "a0000051-0000-4000-8000-000000000051";

/** What the owner typed above the files. */
const OWNER_WORDS = "here is the acme release chart, and my notes on ABC-1";

/** The synthetic text file's contents: under a kilobyte, so its size reads in bytes. */
const NOTES = "# ABC-1\n\n- migrations run tonight\n- changelog needs one more pass\n";

/** What `talk attach --json` prints for a kept file. */
const AttachReceipt = z.object({
  bytes: z.number(),
  kind: z.enum(["picture", "text"]),
  name: z.string(),
  path: z.string(),
});

/** The part of `talk thread --json` the read-back checks. */
const ThreadRead = z.object({ turns: z.array(z.looseObject({ text: z.string(), who: z.string() })) });

/**
 * Run one seeding verb, refusing with what it printed on a non-zero exit.
 *
 * @param args the arguments after `slopweaver`
 * @param target the worker's home and the run's store
 * @returns what it printed
 */
function mustRun({ args, target }: { args: readonly string[]; target: WalkSeedTarget }): string {
  const run = runVerb({ args, target });
  if (run.status !== 0) {
    throw new Error(`slopweaver ${args.join(" ")} exited ${String(run.status)}:\n${run.stdout}\n${run.stderr}`);
  }
  return run.stdout;
}

/**
 * A size as the composer's line writes it (`site/lib/draftMediaText.ts` `fileSizeLabel`), for the sizes this seed keeps:
 * whole bytes under a kilobyte, kilobytes past it. A file of a megabyte or more is refused rather than labelled.
 *
 * @param bytes the kept file's size
 * @returns the label
 */
function sizeLabel({ bytes }: { bytes: number }): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes >= 1024 * 1024) {
    throw new Error(`the seed keeps files under a megabyte; this one is ${String(bytes)} bytes`);
  }
  const kilobytes = bytes / 1024;
  const shown = kilobytes < 10 ? kilobytes.toFixed(1) : String(Math.round(kilobytes));
  return `${shown} KB`;
}

/**
 * Keep one file through the real `talk attach` and write the line the owner's message carries for it.
 *
 * @param file the staged file
 * @param name the name it is kept under
 * @param target the worker's home and the run's store
 * @returns the attachment line
 */
function keptLine({ file, name, target }: { file: string; name: string; target: WalkSeedTarget }): string {
  const printed = mustRun({ args: ["talk", "attach", "--file", file, "--name", name, "--json"], target });
  const receipt = AttachReceipt.parse(safeJsonParse({ label: "talk attach --json", text: printed }));
  const what = receipt.kind === "picture" ? "a picture" : "a text file";
  const size = sizeLabel({ bytes: receipt.bytes });
  return `[Attached: ${JSON.stringify(receipt.name)}, ${what} of ${size}, saved at ${JSON.stringify(receipt.path)}. Read it with file_read.]`;
}

/**
 * Seed the sent-attachments walk: the two files kept, the typed conversation written, and the owner's message read
 * back word for word.
 *
 * @param target the worker's home and the run's store
 */
export function seedMessengerSentAttachmentsWalk({ target }: { target: WalkSeedTarget }): void {
  const scratch = mkdtempSync(join(tmpdir(), "sw-walk-messenger-"));
  try {
    const notes = join(scratch, "notes.md");
    writeFileSync(notes, NOTES);
    const lines = [
      keptLine({ file: join(REPOSITORY_ROOT, "desktop", "assets", "logo.png"), name: "release-chart.png", target }),
      keptLine({ file: notes, name: "abc-1-notes.md", target }),
    ];
    const owner = `${OWNER_WORDS}\n\n${lines.join("\n")}`;
    // A minute ago, so the conversation reads as today's; each line a few seconds after the last.
    const startMs = Date.now() - 60_000;
    const at = ({ afterMs }: { afterMs: number }): string => new Date(startMs + afterMs).toISOString();
    const batch = [
      {
        atIso: at({ afterMs: 0 }),
        kind: "open",
        model: "gpt-live",
        sessionId: "sess_walk",
        surface: "typed",
        voice: "marin",
      },
      {
        atIso: at({ afterMs: 5_000 }),
        final: true,
        // The id a typed send's owner turn carries (`src/talk/typedOwnerIntake.ts`), so the bubble draws as one does.
        id: "typed-owner-a0000052-0000-4000-8000-000000000052",
        kind: "segment",
        text: owner,
        who: "owner",
      },
      {
        atIso: at({ afterMs: 20_000 }),
        final: true,
        id: "v-1",
        kind: "segment",
        text: "Got the chart and the notes. The release is on track.",
        who: "voice",
      },
    ];
    const entries = join(scratch, "batch.jsonl");
    writeFileSync(entries, batch.map((line) => `${JSON.stringify(line)}\n`).join(""));
    mustRun({ args: ["talk", "transcript", "--call", CALL, "--entries-file", entries, "--json"], target });
    const thread = ThreadRead.parse(
      safeJsonParse({ label: "talk thread --json", text: mustRun({ args: ["talk", "thread", "--json"], target }) }),
    );
    if (!thread.turns.some((turn) => turn.who === "owner" && turn.text === owner)) {
      throw new Error(
        "the sent-attachments seed wrote the owner's message, and talk thread does not read it back whole",
      );
    }
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
}
