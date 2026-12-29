import { AsyncLocalStorage } from "node:async_hooks";

type WaitUntil = (task: Promise<unknown>) => void;

const runtime = new AsyncLocalStorage<WaitUntil>();

/**
 * Runs an auth request with the runtime's `waitUntil` (Next.js `after`), so
 * an email sent after the answer is not lost when the function is frozen.
 */
export const runWithWaitUntil = <T>(
  waitUntil: WaitUntil | undefined,
  run: () => T,
): T => (waitUntil ? runtime.run(waitUntil, run) : run());

/**
 * Better Auth's background tasks: confirmation and reset emails do not hold
 * the answer. A long-running server needs no `waitUntil`: the promise just
 * completes.
 */
export const keepAlive = (task: Promise<unknown>) => {
  runtime.getStore()?.(task);
};
