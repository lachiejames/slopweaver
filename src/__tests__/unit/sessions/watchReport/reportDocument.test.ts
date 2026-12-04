/* The `--json` document a watch prints: the rows, the suppressed count, the instant, what the drain could not see and the pin read. */
import { describe, expect, it } from "vitest";

import { sessionWatchReportDocument, supervisorPinReadingOf } from "../../../../sessions/watchReportDocument.js";
import { NOW, UNMAPPED_ROW } from "./harness.js";

describe("sessionWatchReportDocument", () => {
  it("carries the rows, the suppressed count, the instant, what the drain could not see and the pin read", () => {
    const document = sessionWatchReportDocument({
      diagnostics: ["some events were MISSED"],
      observedAtIso: NOW,
      report: { rows: [UNMAPPED_ROW], suppressed: 385, suppressedOldestQuietMinutes: 8786 },
      supervisorPin: "absent",
    });

    expect(document).toStrictEqual({
      diagnostics: ["some events were MISSED"],
      observedAtIso: NOW,
      rows: [UNMAPPED_ROW],
      supervisorPin: "absent",
      suppressed: 385,
      suppressedOldestQuietMinutes: 8786,
    });
  });

  it("writes null, not an absent key, when nothing was suppressed", () => {
    const document = sessionWatchReportDocument({
      diagnostics: [],
      observedAtIso: NOW,
      report: { rows: [], suppressed: 0, suppressedOldestQuietMinutes: undefined },
      supervisorPin: "recorded",
    });

    expect(JSON.parse(JSON.stringify(document)) as unknown).toStrictEqual({
      diagnostics: [],
      observedAtIso: NOW,
      rows: [],
      supervisorPin: "recorded",
      suppressed: 0,
      suppressedOldestQuietMinutes: null,
    });
  });
});

describe("supervisorPinReadingOf", () => {
  it("names a record recorded, and an absent or unreadable one by its own kind", () => {
    expect([
      supervisorPinReadingOf({
        disposition: {
          kind: "pin",
          record: {
            pinnedAtIso: NOW,
            session: { host: "claude-code", id: "00000000-0000-4000-8000-000000000001" },
            workspaceId: "W1",
            workspaceRef: "workspace:1",
          },
        },
      }),
      supervisorPinReadingOf({ disposition: { kind: "absent" } }),
      supervisorPinReadingOf({ disposition: { kind: "unreadable", named: [], why: "the pin file is not JSON" } }),
    ]).toEqual(["recorded", "absent", "unreadable"]);
  });
});
