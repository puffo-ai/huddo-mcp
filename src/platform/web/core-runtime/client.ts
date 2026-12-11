import { handsOver, isNewer, thisBuild } from "./build-handover";
import { CoreForwarder, type ForwarderEvents } from "./forwarder";
import type { HostConfig, HostStatus } from "./host";
import { broadcastChannel, type Build, type CallKind, type CallOutcome, type Channel } from "./protocol";
import { currentWebClientLabel } from "../../../http/client-label";

export type CoreClient = Readonly<{
  call(kind: CallKind, payload: string): Promise<CallOutcome>;
  close(): void;
  /** See CoreForwarder.failUnsent. */
  failUnsent?(reason: "no_runtime" | "not_started"): void;
}>;

export type PageLifecycle = Readonly<{
  on(event: "freeze" | "resume", run: () => void): () => void;
}>;

export type CoreClientDeps = Readonly<{
  createWorker(): Worker;
  channel(): Channel & { close(): void };
  label?(): string;
  lifecycle?: PageLifecycle;
  /** This tab's build; without it the tab never hands over or reloads. */
  build?: Build;
  reload?(): void;
}>;

/** The page event that also means `freeze` or `resume`, when its `persisted` is true. */
const CACHE_EVENT = { freeze: "pagehide", resume: "pageshow" } as const;

/**
 * `freeze` and `resume`, and also a page going into the back-forward cache and coming back from it. Safari fires only
 * `pagehide`/`pageshow` with `persisted` for a cached page, and a cached page's Worker keeps its place on the lock.
 * Chromium fires both kinds; the second of each pair finds the Worker already stopped or already started.
 */
export const documentLifecycle: PageLifecycle = {
  on(event, run) {
    if (typeof document === "undefined") return () => undefined;
    const cacheEvent = CACHE_EVENT[event];
    const onCache = (pageEvent: Event) => {
      // @story-line web.core.back-forward-cache
      if ((pageEvent as PageTransitionEvent).persisted) run();
    };
    document.addEventListener(event, run);
    window.addEventListener(cacheEvent, onCache);
    return () => {
      document.removeEventListener(event, run);
      window.removeEventListener(cacheEvent, onCache);
    };
  },
};

/** How a retired tab reloads. The app installs one that reloads once per build and then waits (src/update-wait.ts). */
let retireReload: () => void = () => window.location.reload();

export function installRetireReload(reload: () => void): void {
  retireReload = reload;
}

/** How long a reload waits for this tab's Worker to say it stopped before it ends the Worker anyway. */
export const STOP_WAIT_MS = 1_500;

const stoppers = new Set<() => Promise<void>>();

/**
 * Before this page reloads: its Worker stops taking calls, lets the ones it has taken store their replies, stops the
 * runtime and frees the lock, so the next page can lead at once (an iPhone can keep an ended page's Worker alive).
 */
export async function stopForReload(): Promise<void> {
  await Promise.all([...stoppers].map((stop) => stop()));
}

const browserDeps: CoreClientDeps = {
  createWorker: () =>
    new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "huddo-core-runtime" }),
  channel: () => broadcastChannel(),
  label: currentWebClientLabel,
  lifecycle: documentLifecycle,
  build: thisBuild,
  reload: () => retireReload(),
};

/**
 * Every tab starts a Worker; the lock winner runs the runtime, calls always go through the channel. A tab the browser
 * freezes or caches stops its Worker first, so a frozen or cached page never keeps the lock, or its place in the queue
 * for it, from the other pages, also while it stops one for a reload; it starts a new Worker when it resumes or comes
 * back (formal/app/BackForwardCache.tla).
 *
 * After a deploy (formal/app/BuildHandover.tla): a tab of a newer build asks an older leader to step down, and a tab
 * that sees a newer leader, or whose Worker stepped down or found a newer build, stops its Worker and reloads.
 */
export function startCoreClient(
  config: HostConfig,
  handlers: ForwarderEvents & { onStatus?(status: HostStatus): void } = {},
  deps: CoreClientDeps = browserDeps,
): CoreClient {
  const own = deps.build && handsOver(deps.build) ? deps.build : null;
  let retired = false;
  const stoppedHandlers = new WeakMap<Worker, () => void>();
  let worker: Worker | null = startWorker();
  const channel = deps.channel();
  const forwarder = new CoreForwarder(channel, {
    ...handlers,
    onLeader(epoch, build) {
      handlers.onLeader?.(epoch, build);
      if (!own || !build) return;
      if (isNewer(build, own)) retire();
      else if (isNewer(own, build)) channel.post({ type: "step_down" });
    },
  });
  const stopFreeze = deps.lifecycle?.on("freeze", () => {
    worker?.terminate();
    worker = null;
  });
  const stopResume = deps.lifecycle?.on("resume", () => {
    if (!retired) worker ??= startWorker();
    forwarder.rediscover();
  });
  let stopping: Promise<void> | null = null;
  const stopForReload = () => {
    stopping ??= (async () => {
      retired = true;
      const current = worker;
      if (!current) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, STOP_WAIT_MS);
        stoppedHandlers.set(current, () => {
          clearTimeout(timer);
          resolve();
        });
        current.postMessage({ type: "stop" });
      });
      current.terminate();
      if (worker === current) worker = null;
    })();
    return stopping;
  };
  stoppers.add(stopForReload);
  return {
    async call(kind, payload) {
      const outcome = await forwarder.call(kind, payload);
      // An older leader's core does not know this tab's command: ask it again to check for a newer build.
      if (own && outcome.status === "done" && outcome.envelope.includes('"invalid_request"') && outcome.envelope.includes("unknown variant")) {
        channel.post({ type: "step_down" });
      }
      return outcome;
    },
    failUnsent: (reason) => forwarder.failUnsent(reason),
    close() {
      stoppers.delete(stopForReload);
      stopFreeze?.();
      stopResume?.();
      forwarder.dispose();
      channel.close();
      worker?.terminate();
      worker = null;
    },
  };

  /** This tab never runs the runtime again: a newer build has it, or may have changed its store. */
  function retire(): void {
    if (retired) return;
    retired = true;
    worker?.terminate();
    worker = null;
    deps.reload?.();
  }

  function startWorker(): Worker {
    const next = deps.createWorker();
    let heard = false;
    next.onmessage = (event: MessageEvent<HostStatus>) => {
      heard = true;
      if (event.data.type === "stopped") stoppedHandlers.get(next)?.();
      else if (event.data.type === "outdated" || event.data.type === "stepped_down") retire();
      else handlers.onStatus?.(event.data);
    };
    // A Worker script that fails to load (an asset gone after a deploy, a blocked request) fires only this event.
    // Once the Worker has reported a status it is running, and its own failures arrive as statuses instead.
    next.onerror = (event: Event) => {
      if (heard) return;
      handlers.onStatus?.({
        type: "failed",
        error: (event as ErrorEvent).message || "the runtime worker could not load",
        reason: "worker_load",
      });
    };
    next.postMessage(deps.label ? { ...config, clientLabel: deps.label() } : config);
    return next;
  }
}
