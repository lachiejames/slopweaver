/**
 * The Messenger's long-poll: a `conversation.events.read` with nothing past its cursor waits here until its
 * conversation moves or its wait runs out, whichever is first. Every waiter is released exactly once, and the timer it
 * held is cleared when it is woken early, so a read never outlives its own `waitMs` and leaves nothing behind.
 *
 * The clock is injected (`setTimer`/`clearTimer`), so the release rules are exercised without a real timer; the app
 * passes `setTimeout` (`sessionHosting.ts`).
 */

/** The waiters the control plane holds. */
export interface ConversationWaiters {
  /** Resolve once `sessionId`'s conversation moves, or `waitMs` passes. */
  readonly wait: (options: { readonly sessionId: string; readonly waitMs: number }) => Promise<void>;
  /** Release every read waiting on `sessionId`. */
  readonly wake: (options: { readonly sessionId: string }) => void;
  /** How many reads wait on `sessionId` now. */
  readonly waiting: (options: { readonly sessionId: string }) => number;
}

/**
 * The waiters, over the clock given.
 *
 * @param setTimer start a timer that calls `fire` once after `ms`
 * @param clearTimer cancel a timer `setTimer` started
 * @returns the waiters
 */
export function makeConversationWaiters<Timer>({
  setTimer,
  clearTimer,
}: {
  setTimer: (options: { ms: number; fire: () => void }) => Timer;
  clearTimer: (timer: Timer) => void;
}): ConversationWaiters {
  const bySession = new Map<string, Set<() => void>>();
  const release = ({ sessionId, waiter }: { sessionId: string; waiter: () => void }): void => {
    const held = bySession.get(sessionId);
    held?.delete(waiter);
    if (held?.size === 0) {
      bySession.delete(sessionId);
    }
  };
  return {
    wait: async ({ sessionId, waitMs }) => {
      await new Promise<void>((resolve) => {
        let timer: Timer | undefined;
        const waiter = (): void => {
          release({ sessionId, waiter });
          if (timer !== undefined) {
            clearTimer(timer);
          }
          resolve();
        };
        const held = bySession.get(sessionId);
        if (held === undefined) {
          bySession.set(sessionId, new Set([waiter]));
        } else {
          held.add(waiter);
        }
        timer = setTimer({ fire: waiter, ms: waitMs });
      });
    },
    waiting: ({ sessionId }) => {
      const held = bySession.get(sessionId);
      return held === undefined ? 0 : held.size;
    },
    wake: ({ sessionId }) => {
      const held = bySession.get(sessionId);
      if (held === undefined) {
        return;
      }
      // Each waiter deletes only itself, and a Set's iteration survives deleting the entry it is on.
      for (const waiter of held) {
        waiter();
      }
    },
  };
}
