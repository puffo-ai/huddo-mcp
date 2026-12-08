import { clearBrowserFailure, reportBrowserFailure } from "./browser-support";
import type { CoreClient, startCoreClient } from "./client";
import type { HostStatus } from "./host";
import { lateTolerantTimeout } from "../../../utils/late-timeout";

export type ClientHandlers = Required<NonNullable<Parameters<typeof startCoreClient>[1]>>;
/** A client started before anyone signs in, and what it heard before an account's session adopts it. */
export type Warm = { apiUrl: string; client: CoreClient; relay: { current: ClientHandlers | null; status?: HostStatus; epoch?: string } };

/** How long a call before sign-in waits for any tab's runtime to answer before it gives up; nothing ran by then. */
export const NO_RUNTIME_MS = 30_000;
/** How long a signed-in tab's start-up waits for any runtime to answer before it fails. */
export const CORE_START_MS = 30_000;
const CORE_START_CEILING_MS = 60_000;

/** Time while the page is suspended does not count toward CORE_START_MS, until the ceiling. */
export const startLimit = (onTimeout: () => void): (() => void) =>
  lateTolerantTimeout(CORE_START_MS, CORE_START_CEILING_MS, onTimeout);

/**
 * Settles the warm client's calls only while no leader was ever heard: then none has reached a runtime, so failing
 * them can't lose a sign-up. A runtime that can't start fails them at once; none answering fails them after NO_RUNTIME_MS.
 */
function warmGate(inner: () => CoreClient) {
  let led = false;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const stopWaiting = () => {
    clearTimeout(waiting);
    waiting = undefined;
  };
  return {
    failed(error: string) {
      if (led) return;
      stopWaiting();
      inner().failUnsent?.("no_runtime");
      reportBrowserFailure(error);
    },
    leader() {
      led = true;
      stopWaiting();
      clearBrowserFailure();
    },
    wrap(client: CoreClient): CoreClient {
      return {
        ...client,
        call(kind, payload) {
          if (!led && waiting === undefined) {
            waiting = setTimeout(() => {
              waiting = undefined;
              client.failUnsent?.("not_started");
            }, NO_RUNTIME_MS);
          }
          return client.call(kind, payload);
        },
      };
    },
  };
}

export function startWarm(apiUrl: string, start: typeof startCoreClient): Warm {
  const relay: Warm["relay"] = { current: null };
  const gate = warmGate(() => inner);
  const inner = start(
    { apiUrl, namespace: "huddo" },
    {
      onStatus: (status) => {
        relay.status = status;
        if (status.type === "failed") gate.failed(status.error);
        relay.current?.onStatus(status);
      },
      onLeader: (epoch) => {
        relay.epoch = epoch;
        gate.leader();
        relay.current?.onLeader(epoch);
      },
      onEvents: (epoch, events, truncated) => relay.current?.onEvents(epoch, events, truncated),
    },
  );
  return { apiUrl, client: gate.wrap(inner), relay };
}
