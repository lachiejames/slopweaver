/**
 * The handle an app-hosted supervisor is printed and addressed by. Whether an app session may record itself is
 * `pinPlan.ts`'s decision, tested beside it.
 *
 * deleted-with-code: appPinPlan, cmuxPinOverAppRecordRefusal
 */
import { describe, expect, it } from "vitest";

import { appPinLabel } from "../../../supervisor/appPin.js";

const APP_ID = "a0000000-0000-4000-8000-000000000060";

describe("appPinLabel", () => {
  it("is the harness handle", () => {
    expect(appPinLabel({ appSessionId: APP_ID })).toBe(`app:${APP_ID}`);
  });

  it("names the exact id it was handed, so two app sessions never share a label", () => {
    expect(appPinLabel({ appSessionId: "a0000000-0000-4000-8000-000000000061" })).toBe(
      "app:a0000000-0000-4000-8000-000000000061",
    );
  });
});
