/**
 * How many console reads may hold a connection at once, across every console tab, and in what order one tab's reads
 * reach them — pure, so the queue is a unit test.
 *
 * On a tab the owner already had open every sidebar item was a dead click, and on a fresh tab a
 * click showed nothing for one to three seconds. MEASURED on a production build
 * (`bash scripts/docs-site.sh --start`, then `--nav-timing`): one console tab, clicks landed in 272–3701 ms; four
 * console tabs in one browser, a click to Workstreams took 24 925 ms. Chrome gives one origin six
 * HTTP/1.1 connections, shared by EVERY tab of the profile, and every console page holds 13 `/api/live` reads at
 * load and ~10 more every twenty seconds, each 1–7 s (the board 22–33 s on the owner's machine) — the shell's own badges and
 * voice subscribe to most of them on every page. A click's navigation request queued behind them: issued at +60 ms,
 * answered at +2027 ms, for a page whose server render takes 3 ms. `liveQuiet.ts` met the same pool from the voice's
 * side.
 *
 * So the live reads share {@link LIVE_READ_SLOTS} slots across the whole origin — Web Locks, which every tab of one
 * origin shares — and the other connections stay free for what the owner clicks: the navigation, its prefetches, its
 * chunks, a press. Only the live route is gated; a press, a sync or the voice's own requests are never queued
 * behind a poll.
 *
 * Web Locks queue each name first come first served, with no priority, so a page's own first read used to join the
 * back of every poll tick already waiting. MEASURED on the real desktop app (`slopweaver desktop e2e`,
 * then `navigator.locks.query()` on `/alignment` after 20 s): all three slots held and ~48 lock requests pending,
 * ~37 from the main window and ~11 from the voice window, and the page's `alignment-board` read never left within
 * 30 s because the shell's twenty-second ticks kept refilling the queue ahead of it. So each tab puts a
 * {@link LiveReadQueue} in front of the locks: at most {@link LIVE_READ_SLOTS} of its reads are exposed to them at
 * once, a `foreground` read (a channel with nothing current drawn yet, or a press) goes ahead of a `poll`, and while polls
 * wait they get one grant in every `limit + 1`, oldest first, so no tick starves. The queue is
 * per tab — one window cannot reorder another's — so the voice window's reads already waiting on a lock stay ahead
 * of a later page read in the main window; the most any one window keeps waiting there is its own three.
 *
 * Among the reads that go ahead of a poll, the routed PAGE's go first, ahead of the shell's badges and the sidebar's
 * first reads. Which reads are the page's is decided by where they render, never declared by the page: the shell wraps
 * its `<main>` in one boundary (`site/components/live/liveReadScope.tsx`), so a page that names nothing still goes
 * first. MEASURED on the shipped browser lane (`yarn test:e2e`, the Fleet spec's `[request-timing]` lines): when only the
 * Queue declared its reads, Fleet's own were issued 32-43 s after navigation behind about 25 shell reads, each under
 * 1.4 s at the server, and its health line drew at +44.5 s against a 45 s wait. MEASURED on the desktop app's work-context Queue over a synthetic store (`slopweaver desktop e2e --context work
 * --only queue`): the Queue's held replies, review drafts and import questions had not answered 20s after the page
 * opened and its board read was still in flight at the 30s cap, while each verb alone answered in 1.8–2.8s
 * (`/usr/bin/time -p slopweaver queue list --json`), so the time went on waiting for one of the three slots. The
 * class is bounded: a channel's read is primary only until it draws a current reading, or for a press, so it can never
 * hold the other lines back past one read per channel the page reads. A read's line is asked again each time a slot is
 * handed back, so a read the shell queued on a channel the page then joined moves up with it.
 *
 * Within the primary line a page may say which of its first reads its first draw is judged from, as an opening order
 * on each reader (`useLive`'s `openingOrder`): the lowest goes first, a tie and every unranked read first come first
 * served behind them. A read only queues; the tab's slots are filled once the turn that asked has finished
 * ({@link fillLiveReadSlots}), so a page's mount effects, which React runs children first, all reach the queue before
 * any of them takes a slot. MEASURED on the shipped browser lane after the page went ahead of the shell (`yarn
 * test:e2e`, the Fleet spec's `[request-timing]` lines): Fleet's capacity reading, which its health line and its state
 * are judged from, was its ninth read, issued 16.6 s after navigation behind the machine series, the board and the
 * plans, and the health line drew 0.3 s after it answered.
 */

/** Live reads in flight at once across every console tab: three of the origin's six connections, the rest the owner's. */
export const LIVE_READ_SLOTS = 3;

/**
 * The lock names the slots are held under, one per slot.
 *
 * @returns the names, `sw-live-0` upward
 */
export function liveSlotNames(): readonly string[] {
  return Array.from({ length: LIVE_READ_SLOTS }, (_, index) => `sw-live-${String(index)}`);
}

/**
 * Which line a read waits in: a first reading or a press on a channel the routed page reads, any other
 * first reading or press, or a refresh of a reading already drawn.
 */
export type LiveReadPriority = "primary" | "foreground" | "poll";

/**
 * Why a read was asked for: a mount, the channel's timer, a press, a re-read a server failure owed, or the read a
 * quiet hold owed once released.
 */
export type LiveReadCause = "mount" | "poll" | "press" | "retry" | "catch-up";

/**
 * Who reads a channel: the routed page's own content, or only the shell around it (the sidebar and its badges, the
 * voice, the build line). Decided by where the reader renders, never by the reader saying so.
 */
export type LiveReadScope = "page" | "shell";

/**
 * Where a waiting read stands: its line, and within the primary line the opening order the routed page declared for
 * it — `undefined` for a read that is unranked, which waits behind every ranked one in its line.
 */
export interface LiveReadOrder {
  readonly line: LiveReadPriority;
  readonly openingOrder: number | undefined;
}

/** One read waiting for a slot: what grants it, and where it stands, asked again each time a slot comes back. */
export interface LiveReadWaiter {
  readonly grant: () => void;
  readonly order: () => LiveReadOrder;
}

/**
 * One tab's admission to the live-read slots: how many of its reads are exposed to the locks, who waits, in the order
 * they asked, and how many primary or foreground reads have gone ahead of the oldest waiting poll.
 */
export interface LiveReadQueue {
  readonly limit: number;
  inUse: number;
  aheadGrantsWhilePollWaited: number;
  readonly waiting: LiveReadWaiter[];
}

/**
 * Which line a read is in. A press always goes ahead, because the owner is waiting on what they just wrote; any other read goes
 * ahead until its channel has drawn a CURRENT reading — one a read of this channel answered, or one handed over by a
 * channel another component keeps polled. A tick, a retry or a catch-up over a current reading is background work.
 *
 * A tile showing "loading" and a tile showing a reading kept from an earlier visit or saved by an earlier console
 * process are the same case: nothing current is on screen. MEASURED on the owner's `/fleet`:
 * "Why not more", "Plan usage" and the parked rows' wake all read "3.4h ago", the history's newest tick hours old,
 * each a reading the tab kept from its visit before (`liveRetained.ts`), while the ledger held readings of every one
 * from half an hour earlier
 * (`slopweaver reading list --producer "machine capacity"`). The mount's re-read of each waited in the poll line
 * behind every shell tick, so a figure hours old stood as the fleet's state.
 *
 * A read that goes ahead goes in the primary line when the routed page reads its channel, so the page's own first
 * readings are not queued behind the shell's. Never a tick over a current reading: that stays background work
 * whoever reads the channel, which is what bounds the primary line.
 *
 * @param hasCurrentReading whether a tile has drawn a reading this channel's own read answered (or a polled channel
 *   handed over as current), never a kept or saved one, whose age nothing bounds
 * @param scope `page` while any reader of the channel renders inside the routed page, else `shell`
 * @returns the line to wait in
 */
export function liveReadPriority({
  cause,
  hasCurrentReading,
  scope,
}: {
  cause: LiveReadCause;
  hasCurrentReading: boolean;
  scope: LiveReadScope;
}): LiveReadPriority {
  if (cause !== "press" && hasCurrentReading) {
    return "poll";
  }
  if (scope === "page") {
    return "primary";
  }
  return "foreground";
}

/**
 * Where a read stands in the queue: its line ({@link liveReadPriority}), and the routed page's declared opening order
 * only for a page's first read in the primary line. A press, a retry, a catch-up and a tick are never ranked, so a
 * channel whose read keeps failing cannot hold the head of the primary line, and a tick over a current reading stays
 * background work whatever the page declared.
 *
 * @param openingOrder the lowest opening order any of the channel's page readers declared, `undefined` for none
 * @returns the read's line and, for a ranked first read, its opening order
 */
export function liveReadOrder({
  cause,
  hasCurrentReading,
  scope,
  openingOrder,
}: {
  cause: LiveReadCause;
  hasCurrentReading: boolean;
  scope: LiveReadScope;
  openingOrder: number | undefined;
}): LiveReadOrder {
  const line = liveReadPriority({ cause, hasCurrentReading, scope });
  if (cause !== "mount" || line !== "primary") {
    return { line, openingOrder: undefined };
  }
  return { line, openingOrder };
}

/**
 * The primary waiter that goes first: the lowest declared opening order, the oldest of a tie, else the oldest unranked.
 *
 * @param orders each waiter's standing, oldest first
 * @returns its index, or -1 when no primary read waits
 */
function nextPrimary({ orders }: { orders: readonly LiveReadOrder[] }): number {
  let ranked = -1;
  let rankedOrder = 0;
  let unranked = -1;
  orders.forEach((order, index) => {
    if (order.line !== "primary") {
      return;
    }
    if (order.openingOrder === undefined) {
      if (unranked < 0) {
        unranked = index;
      }
      return;
    }
    if (ranked < 0 || order.openingOrder < rankedOrder) {
      ranked = index;
      rankedOrder = order.openingOrder;
    }
  });
  if (ranked >= 0) {
    return ranked;
  }
  return unranked;
}

/**
 * Which waiting read a slot goes to, from each waiter's standing in the order they asked. The primary read first — by
 * opening order, then oldest — else the oldest foreground read, unless `limit` of either have already gone ahead of a
 * waiting poll, when the oldest poll does, so no tick starves.
 *
 * @param orders each waiter's standing, oldest first
 * @param aheadGrantsWhilePollWaited how many primary or foreground reads have gone ahead of the oldest waiting poll
 * @param limit how many of them may go ahead of it
 * @returns the index of the waiter to grant, or `undefined` when nobody waits
 */
export function nextLiveReadWaiter({
  orders,
  aheadGrantsWhilePollWaited,
  limit,
}: {
  orders: readonly LiveReadOrder[];
  aheadGrantsWhilePollWaited: number;
  limit: number;
}): number | undefined {
  const poll = orders.findIndex((order) => order.line === "poll");
  let ahead = nextPrimary({ orders });
  if (ahead < 0) {
    ahead = orders.findIndex((order) => order.line === "foreground");
  }
  if (poll >= 0 && (ahead < 0 || aheadGrantsWhilePollWaited >= limit)) {
    return poll;
  }
  if (ahead >= 0) {
    return ahead;
  }
  return undefined;
}

/**
 * A queue nobody holds a slot in.
 *
 * @param limit how many of this tab's reads may be exposed to the locks at once, and how many primary or foreground
 *   grants may pass a waiting poll
 * @returns the queue
 */
export function openLiveReadQueue({ limit }: { limit: number }): LiveReadQueue {
  return { aheadGrantsWhilePollWaited: 0, inUse: 0, limit, waiting: [] };
}

/**
 * Ask for a slot: the read waits in the queue until {@link fillLiveReadSlots} or a returned slot grants it. Never
 * granted here, even with a slot free, so every read asked in one turn is weighed against the others before any of
 * them takes one.
 *
 * @param queue the tab's queue
 * @param grant called once the slot is this caller's
 * @param order where the read stands, asked each time a slot is given out
 */
export function queueLiveRead({
  grant,
  order,
  queue,
}: {
  grant: () => void;
  order: () => LiveReadOrder;
  queue: LiveReadQueue;
}): void {
  queue.waiting.push({ grant, order });
}

/**
 * Give one free slot to the waiter {@link nextLiveReadWaiter} names. The count of reads gone ahead of a waiting poll
 * rises with a grant that passes one, and starts again once a poll has its slot or nobody waits.
 *
 * @returns whether a waiter was granted
 */
function grantNext({ queue }: { queue: LiveReadQueue }): boolean {
  const orders = queue.waiting.map((waiter) => waiter.order());
  const at = nextLiveReadWaiter({
    aheadGrantsWhilePollWaited: queue.aheadGrantsWhilePollWaited,
    limit: queue.limit,
    orders,
  });
  if (at === undefined) {
    queue.aheadGrantsWhilePollWaited = 0;
    return false;
  }
  const passesPoll = orders[at].line !== "poll" && orders.some((order) => order.line === "poll");
  if (passesPoll) {
    queue.aheadGrantsWhilePollWaited += 1;
  } else {
    queue.aheadGrantsWhilePollWaited = 0;
  }
  // `at` indexes `orders`, which mapped `waiting` one to one, so a waiter is there.
  const next = queue.waiting.splice(at, 1)[0];
  queue.inUse += 1;
  next.grant();
  return true;
}

/**
 * Give every free slot to a waiting read, best standing first. The browser calls this once the turn that queued reads
 * has finished (`site/components/live/liveSlot.ts`), so the reads a page's mount effects asked for are all weighed
 * together; it adds no read and holds none back past that turn.
 *
 * @param queue the tab's queue
 */
export function fillLiveReadSlots({ queue }: { queue: LiveReadQueue }): void {
  let granted = true;
  while (granted && queue.inUse < queue.limit) {
    granted = grantNext({ queue });
  }
}

/**
 * Hand a slot back: straight to the next waiter when there is one ({@link nextLiveReadWaiter}), so the count never
 * dips between them. With nobody waiting the slot is freed.
 *
 * @param queue the tab's queue
 */
export function releaseLiveRead({ queue }: { queue: LiveReadQueue }): void {
  queue.inUse -= 1;
  fillLiveReadSlots({ queue });
}
