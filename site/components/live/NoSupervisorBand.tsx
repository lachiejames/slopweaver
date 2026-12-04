/*
 * The Fleet page's band for a fleet with no supervisor it can confirm. The words are `lib/noSupervisorBand.ts`'s; this
 * file only draws them, with the reading's own age so an old reading never reads as current. Read-only: it points at
 * the desktop app's Recovery press and holds no button, link or handler of its own.
 */
import type { ReactElement } from "react";

import { noSupervisorBandOf } from "../../lib/noSupervisorBand";
import { ReadingAge } from "./ReadingAge";
import type { Seats } from "./readNow";

/**
 * The band, or nothing when the reading confirms a supervisor, could hold it, or predates the pin field.
 *
 * @param seats the `session watch` reading the page's cards come off
 * @returns the band, or `null`
 */
export function NoSupervisorBand({ seats }: { seats: Seats }): ReactElement | null {
  const band = noSupervisorBandOf({ seats });
  if (band === undefined) {
    return null;
  }
  return (
    <section
      className="grid gap-0.5 rounded-r-md border-l-[3px] border-warning bg-warning/10 px-3 py-2"
      data-no-supervisor={band.arm}
    >
      <p className="m-0 text-[1rem] font-semibold">{band.headline}</p>
      <p className="m-0 text-[0.86rem]">{band.why}</p>
      <p className="m-0 text-[0.86rem]">{band.pointer}</p>
      <p className="m-0 text-[0.76rem] text-muted-foreground">
        read <ReadingAge iso={seats.observedAtIso} />
      </p>
    </section>
  );
}
