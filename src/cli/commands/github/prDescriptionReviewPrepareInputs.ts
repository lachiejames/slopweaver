/**
 * What `slopweaver github pr review-prepare` reads from disk: the exact body, the outgoing comments, every image's
 * bytes and every `--evidence` file, with the fleet-finding record for `--branch` placed first among the evidence.
 * The packet built over them is `./prDescriptionReviewPrepareRun.ts`.
 */
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { err, ok, type Result } from "#lib/result.js";

import { findingPacketEvidence } from "../../../outbound/github/descriptionFindingEvidence.js";
import { descriptionReviewBodyInput } from "../../../outbound/github/descriptionReviewBodyInput.js";
import {
  type DescriptionReviewError,
  DescriptionReviewErrors,
} from "../../../outbound/github/descriptionReviewErrors.js";
import type { PacketEvidence, PacketImage } from "../../../outbound/github/descriptionReviewPacket.js";
import type { DescriptionReviewComment } from "../../../outbound/github/descriptionReviewTypes.js";
import { readFindingBoard } from "./findingRulingGate.js";
import type { DescriptionImageInput, GithubPrReviewPrepareArgs } from "./prDescriptionReviewCore.js";
import { parseDescriptionComments, parseDescriptionImages } from "./prDescriptionReviewFiles.js";

/** Read one file as UTF-8 text, or name it. */
function readText({ path }: { path: string }): Result<string, DescriptionReviewError> {
  try {
    return ok(readFileSync(path, "utf8"));
  } catch (error: unknown) {
    return err(DescriptionReviewErrors.inputUnreadable({ detail: errorMessage({ error }), path }));
  }
}

/** Read every image entry's bytes, or the first file that could not be read. */
function readImages({
  inputs,
}: {
  inputs: readonly DescriptionImageInput[];
}): Result<PacketImage[], DescriptionReviewError> {
  const images: PacketImage[] = [];
  for (const input of inputs) {
    const extension = extname(input.file).replace(/^\./, "");
    try {
      images.push({
        bytes: readFileSync(input.file),
        extension: extension === "" ? "bin" : extension,
        image: input.image,
      });
    } catch (error: unknown) {
      return err(DescriptionReviewErrors.inputUnreadable({ detail: errorMessage({ error }), path: input.file }));
    }
  }
  return ok(images);
}

/** Read the `--images` file, then every image it names. */
function imagesFrom({ imagesFile }: { imagesFile: string | undefined }): Result<PacketImage[], DescriptionReviewError> {
  if (imagesFile === undefined) {
    return ok([]);
  }
  return readText({ path: imagesFile })
    .andThen((text) => parseDescriptionImages({ source: imagesFile, text }))
    .andThen((inputs) => readImages({ inputs }));
}

/** Read every `--evidence` file. */
function evidenceFrom({ paths }: { paths: readonly string[] }): Result<PacketEvidence[], DescriptionReviewError> {
  const evidence: PacketEvidence[] = [];
  for (const path of paths) {
    const text = readText({ path });
    if (text.isErr()) {
      return err(text.error);
    }
    evidence.push({ contents: text.value, name: basename(path) });
  }
  return ok(evidence);
}

/** What a prepare reads from disk. */
export interface PrepareInputs {
  readonly body: string;
  readonly comments: readonly DescriptionReviewComment[];
  readonly evidence: PacketEvidence[];
  readonly images: PacketImage[];
}

/**
 * The body, outgoing comments, images and evidence a prepare names, each read from disk, with the fleet-finding
 * record for `--branch` placed first among the evidence.
 *
 * @returns every input read, or the first file that could not be read or parsed
 */
export function readPrepareInputs({
  args,
  home,
}: {
  args: GithubPrReviewPrepareArgs;
  home: string;
}): Result<PrepareInputs, DescriptionReviewError> {
  const bodyRead = readText({ path: args.bodyFile }).andThen((source) =>
    descriptionReviewBodyInput({ path: args.bodyFile, source }),
  );
  return bodyRead.andThen((body) =>
    readText({ path: args.commentsFile })
      .andThen((text) => parseDescriptionComments({ source: args.commentsFile, text }))
      .andThen((comments) =>
        imagesFrom({ imagesFile: args.imagesFile }).andThen((images) =>
          evidenceFrom({ paths: args.evidenceFiles })
            .andThen((cited) => withFindingEvidence({ branch: args.branch, cited, home }))
            .map((evidence) => ({ body, comments, evidence, images })),
        ),
      ),
  );
}

/**
 * The fleet-finding record for `--branch`, first, then every `--evidence` file in the order named. A branch no finding
 * row claims leaves the cited files alone.
 */
function withFindingEvidence({
  branch,
  cited,
  home,
}: {
  branch: string;
  cited: readonly PacketEvidence[];
  home: string;
}): Result<PacketEvidence[], DescriptionReviewError> {
  const board = readFindingBoard({ home });
  if (board.isErr()) {
    const { handovers, why } = board.error;
    return err(DescriptionReviewErrors.inputUnreadable({ detail: why, path: handovers }));
  }
  return findingPacketEvidence({ branch, ...board.value }).map((record) =>
    record === undefined ? [...cited] : [record, ...cited],
  );
}
