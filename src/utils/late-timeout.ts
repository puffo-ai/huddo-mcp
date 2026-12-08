const LATE_SLACK_MS = 500;

// A suspended page or a blocked thread runs a timer late, before the events already queued behind it.
// A late fire waits one more window instead of timing out, until the ceiling.
export function lateTolerantTimeout(ms: number, ceilingMs: number, onTimeout: () => void): () => void {
  const start = Date.now();
  let timer: ReturnType<typeof setTimeout>;
  const arm = (due: number) => {
    timer = setTimeout(() => {
      const now = Date.now();
      if (now - due > LATE_SLACK_MS && now - start < ceilingMs) arm(now + ms);
      else onTimeout();
    }, ms);
  };
  arm(start + ms);
  return () => clearTimeout(timer);
}
