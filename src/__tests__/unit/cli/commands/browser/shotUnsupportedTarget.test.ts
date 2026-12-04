import { describe, expect, it } from "vitest";

import { unsupportedTargetBecause } from "../../../../../cli/commands/browser/shotUnsupportedTarget.js";
import { CONSOLE_WALKS } from "../../../../../visualEvidence/consoleWalks.js";

/** The registry's names as the routing line lists them. */
const WALK_NAMES = CONSOLE_WALKS.map((walk) => walk.name).join(", ");

/** What a loopback console address is told. */
const LOOPBACK =
  "no adapter covers this address, so there is nothing to wait for or crop to. For a loopback console address, use " +
  "`browser console-shot --walk <name> --out <file.png>`, which serves this checkout's console over a throwaway home " +
  `and cuts one registered region with a receipt; registered walks: ${WALK_NAMES}. --raw stays diagnostic and ` +
  "carries no capture receipt";

/** What every other unsupported address is told, unchanged from before the routing line. */
const GENERIC =
  "no adapter covers this address, so there is nothing to wait for or crop to. Name one with --target " +
  "(datadog-logs-v1:timeseries, datadog-apm-traces-v1:timeseries), or take a diagnostic whole-page picture with " +
  "--raw — which no form will attach";

describe("unsupportedTargetBecause", () => {
  it("routes the console's own Fleet address to console-shot and every registered walk", () => {
    expect(CONSOLE_WALKS.length).toBeGreaterThan(0);
    expect(unsupportedTargetBecause({ url: "http://127.0.0.1:3000/fleet" })).toBe(LOOPBACK);
  });

  it("names both Fleet card walks in the routing line", () => {
    const because = unsupportedTargetBecause({ url: "http://127.0.0.1:3000/fleet" });
    expect(because).toContain("fleet-supervisor-card");
    expect(because).toContain("fleet-working-now-card");
  });

  it.each(["http://localhost:3000/fleet", "http://localhost.:3000/fleet", "http://[::1]:3000/fleet"])(
    "routes %s, another spelling of this machine",
    (url) => {
      expect(unsupportedTargetBecause({ url })).toBe(LOOPBACK);
    },
  );

  it.each(["https://example.com/dashboard", "https://localhost/fleet", "not a url"])(
    "keeps the generic refusal for %s",
    (url) => {
      expect(unsupportedTargetBecause({ url })).toBe(GENERIC);
    },
  );
});
