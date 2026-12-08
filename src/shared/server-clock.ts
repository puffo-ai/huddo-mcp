let offsetMs = 0;
let learning: Promise<void> | null = null;

/** This device's clock corrected by the server's, for times the server checks inside signed events. */
export function serverNow(): number {
  return Date.now() + offsetMs;
}

/** Reads the server clock from `/health` once per page; an older server, or no answer, keeps the local clock. */
export function learnServerClock(server: { baseUrl: string }): Promise<void> {
  learning ??= fetch(`${server.baseUrl}/health`).then(
    async (response) => {
      const body = (await response.json().catch(() => null)) as { server_time_ms?: unknown } | null;
      if (typeof body?.server_time_ms === "number") offsetMs = body.server_time_ms - Date.now();
      else learning = null;
    },
    () => {
      learning = null;
    },
  );
  return learning;
}

/** The corrected time for a signed event, after reading the server clock if this page hasn't yet. */
export async function signedNow(server: { baseUrl: string }): Promise<number> {
  await learnServerClock(server);
  return serverNow();
}

export function forgetServerClock(): void {
  offsetMs = 0;
  learning = null;
}
