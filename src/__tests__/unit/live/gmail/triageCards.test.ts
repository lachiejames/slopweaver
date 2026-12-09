/**
 * Unit: the triage card pins — written once into the store, imported once from the retired directory, and refused on
 * read when they are not a pin.
 *
 * Ids here are synthetic. The register is the in-memory fake over the real port, decoder and import
 * (`../../triageCardFixture.ts`); the retired files are real files in a `mkdtempSync` home.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { type GmailTriageCard, TriageCardErrors } from "../../../../live/gmail/triageCards.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { memoryTriageCardPort } from "../../../triageCardFixture.js";

const CARD: GmailTriageCard = {
  ids: ["m-1", "m-2"],
  key: "from:a@example.test",
  pinnedAtIso: "2026-09-30T08:00:00.000Z",
  schemaVersion: 1,
  slug: "inbox-triage-1",
};

const now = (): Date => new Date("2026-12-09T01:00:00.000Z");

describe("the triage card port", () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });

  function newHome(): string {
    const home = mkdtempSync(join(tmpdir(), "slopweaver-triage-cards-"));
    homes.push(home);
    return home;
  }

  /** The retired directory of a home, made. */
  function retiredDirectory({ home }: { home: string }): string {
    const directory = stateHomePaths({ home }).live.gmail.triageCards;
    mkdirSync(directory, { recursive: true });
    return directory;
  }

  it("pins a card and reads the pin back whole", async () => {
    const home = newHome();
    const { port } = memoryTriageCardPort({ now });
    unwrap(await port.pin({ card: CARD, home }));
    expect(unwrap(await port.read({ home, slug: "inbox-triage-1" }))).toEqual(CARD);
  });

  it("refuses a second pin under the same slug and keeps the first", async () => {
    const home = newHome();
    const { port, register } = memoryTriageCardPort({ now });
    unwrap(await port.pin({ card: CARD, home }));
    const again = unwrapErr(await port.pin({ card: { ...CARD, ids: ["m-3"] }, home }));
    expect(again).toEqual(TriageCardErrors.alreadyPinned({ slug: "inbox-triage-1" }));
    expect(unwrap(await port.read({ home, slug: "inbox-triage-1" })).ids).toEqual(["m-1", "m-2"]);
    expect(register.store.rows.get("inbox-triage-1")!.revision).toBe(1);
  });

  it("reads an absent pin as not pinned", async () => {
    const { port } = memoryTriageCardPort({ now });
    expect(unwrapErr(await port.read({ home: newHome(), slug: "inbox-triage-1" }))).toEqual(
      TriageCardErrors.notPinned({ slug: "inbox-triage-1" }),
    );
  });

  it("reads a stored row that is not a pin as malformed, naming its key", async () => {
    const { port } = memoryTriageCardPort({
      now,
      seed: [
        { document: { ...CARD, ids: [], slug: "no-ids" }, key: "no-ids" },
        { document: CARD, key: "other-slug" },
      ],
    });
    const home = newHome();
    const read = [
      unwrapErr(await port.read({ home, slug: "no-ids" })),
      unwrapErr(await port.read({ home, slug: "other-slug" })),
    ];
    expect(read).toEqual([
      TriageCardErrors.malformed({ slug: "no-ids" }),
      TriageCardErrors.malformed({ slug: "other-slug" }),
    ]);
  });

  it("lists every pin by slug in byte order, each decoded on its own so a rotten one rides beside the good", async () => {
    const home = newHome();
    const { port } = memoryTriageCardPort({ now, seed: [{ document: { ids: [] }, key: "b-rotten" }] });
    unwrap(await port.pin({ card: { ...CARD, slug: "c-last" }, home }));
    unwrap(await port.pin({ card: { ...CARD, slug: "a-first" }, home }));

    const listed = unwrap(await port.listAll({ home }));

    expect(listed.map((entry) => [entry.slug, entry.card.isOk()])).toEqual([
      ["a-first", true],
      ["b-rotten", false],
      ["c-last", true],
    ]);
    expect(listed[1]!.card._unsafeUnwrapErr()).toEqual(TriageCardErrors.malformed({ slug: "b-rotten" }));
  });

  it("imports the retired pins once, and a later change to the directory is ignored", async () => {
    const home = newHome();
    const directory = retiredDirectory({ home });
    writeFileSync(join(directory, "inbox-triage-1.json"), JSON.stringify(CARD));
    const { port } = memoryTriageCardPort({ now });

    const first = unwrap(await port.read({ home, slug: "inbox-triage-1" }));
    writeFileSync(join(directory, "inbox-triage-1.json"), JSON.stringify({ ...CARD, ids: ["changed"] }));
    writeFileSync(join(directory, "inbox-triage-2.json"), JSON.stringify({ ...CARD, slug: "inbox-triage-2" }));
    const second = unwrap(await port.read({ home, slug: "inbox-triage-1" }));
    const late = await port.read({ home, slug: "inbox-triage-2" });

    expect(first).toEqual(CARD);
    expect(second).toEqual(CARD);
    expect(late._unsafeUnwrapErr()).toEqual(TriageCardErrors.notPinned({ slug: "inbox-triage-2" }));
  });

  it("imports a retired file that is not JSON, or not a pin, as that slug's malformed pin", async () => {
    const home = newHome();
    const directory = retiredDirectory({ home });
    writeFileSync(join(directory, "not-json.json"), "{");
    writeFileSync(join(directory, "no-ids.json"), JSON.stringify({ ...CARD, ids: [], slug: "no-ids" }));
    writeFileSync(join(directory, "other-slug.json"), JSON.stringify(CARD));
    const { port } = memoryTriageCardPort({ now });

    const codes = await Promise.all(
      ["not-json", "no-ids", "other-slug"].map(async (slug) => unwrapErr(await port.read({ home, slug })).code),
    );

    expect(codes).toEqual(["CARD_MALFORMED", "CARD_MALFORMED", "CARD_MALFORMED"]);
  });

  it("skips a retired entry that is not a regular file, and never reads a FIFO", async () => {
    const home = newHome();
    const directory = retiredDirectory({ home });
    writeFileSync(join(directory, "inbox-triage-1.json"), JSON.stringify(CARD));
    mkdirSync(join(directory, "a-directory.json"));
    mkdirSync(join(directory, ".json"));
    symlinkSync(join(home, "nowhere.json"), join(directory, "dangling.json"));
    execFileSync("mkfifo", [join(directory, "a-fifo.json")]);
    const { port } = memoryTriageCardPort({ now });

    const listed = unwrap(await port.listAll({ home }));

    expect(listed.map((entry) => entry.slug)).toEqual(["inbox-triage-1"]);
  });

  it("answers an outage with the typed refusal, and never reads the retired directory", async () => {
    const home = newHome();
    writeFileSync(join(retiredDirectory({ home }), "inbox-triage-1.json"), JSON.stringify(CARD));
    const { port, register } = memoryTriageCardPort({ now });
    register.failNext({ code: "storeUnavailable" });

    const refused = await port.read({ home, slug: "inbox-triage-1" });

    expect(refused._unsafeUnwrapErr()).toEqual(
      TriageCardErrors.storeUnavailable({ doing: "be opened", reason: KEYED_FAKE_OUTAGE_REASON }),
    );
    expect(register.store.marker).toBe(undefined);
  });

  it("refuses the import, naming the file, when a retired file will not read", async () => {
    const home = newHome();
    const directory = retiredDirectory({ home });
    const unreadable = join(directory, "locked.json");
    writeFileSync(unreadable, JSON.stringify(CARD), { mode: 0o000 });
    const { port } = memoryTriageCardPort({ now });

    const refused = await port.read({ home, slug: "locked" });

    expect(refused._unsafeUnwrapErr().code).toBe("CARD_IMPORT_UNREADABLE");
  });
});
