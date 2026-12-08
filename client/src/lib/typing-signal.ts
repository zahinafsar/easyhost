const INTERVAL_MS = 2500;

export const TYPING_TIMEOUT_MS = 4000;

export const createTypingSignal = (send: () => Promise<unknown>) => {
  let last = 0;
  return () => {
    const now = Date.now();
    if (now - last < INTERVAL_MS) {
      return;
    }
    last = now;
    send().catch(() => undefined);
  };
};
