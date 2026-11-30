"use client";

/*
 * The plan register the shell polls, handed to everything under it rather than read again.
 *
 * The sidebar's Settings dot has always polled `plans list --json` on every console page, and the Fleet page names the
 * plans that register holds when the supervisor's capacity reading names none (`../../lib/planMeters.ts`). A second
 * `useLive` subscription on the Fleet page would not be free: a mount joining a polled channel still starts a read of
 * its own whenever the channel's answer is absent, kept from an earlier page, or one interval old
 * (`../../lib/liveJoin.ts` `joinReads`). So the shell reads the register ONCE and this context hands that state down,
 * the way `./shellLanding.tsx` hands down the landing reading — the dot and the Fleet page see the same reading, and
 * the Fleet page starts no read, of the register or of anything a plan's limits would take a probe to learn.
 * `../../__tests__/unit/shellPlans.test.ts` pins that only this file subscribes.
 */

import { createContext, type ReactElement, type ReactNode, useContext } from "react";

import { SIDEBAR_POLL_MS } from "../../lib/sidebarPoll";
import { type PlanLimitsView, readPlanLimits } from "../live/readPlanLimits";
import { type LiveState, useLive } from "../live/useLive";

/** `undefined` outside the shell — a page drawn without it has no plan register reading to join. */
const ShellPlansContext = createContext<LiveState<PlanLimitsView> | undefined>(undefined);

/**
 * Poll the plan register once for the whole console, on the sidebar's cadence, and hand it down.
 *
 * @param children the shell's contents
 * @returns the provider
 */
export function ShellPlansProvider({ children }: { children: ReactNode }): ReactElement {
  const state = useLive<PlanLimitsView>({ everyMs: SIDEBAR_POLL_MS, read: readPlanLimits, slug: "plans" });
  return <ShellPlansContext.Provider value={state}>{children}</ShellPlansContext.Provider>;
}

/**
 * The shell's plan register reading, as it stands. Every reader is drawn inside {@link ShellPlansProvider}, so its
 * absence is a wiring defect, said as one rather than drawn as a reading that never arrives.
 *
 * @param who the component asking, named in the defect
 * @returns the reading's live state
 */
export function useShellPlans({ who }: { who: string }): LiveState<PlanLimitsView> {
  const state = useContext(ShellPlansContext);
  if (state === undefined) {
    throw new Error(`${who} is drawn outside ShellPlansProvider`);
  }
  return state;
}
