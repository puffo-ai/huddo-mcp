/**
 * A wrapping key that is stored but cannot be read, or a new one that cannot be saved. WebKit wraps a stored CryptoKey
 * with a Keychain key, so while the Keychain is likely locked (an app opened from a notification before the phone
 * unlocks) the read comes back empty. A stored key is never replaced in that state: everything under it would be lost.
 */
export const KEY_UNAVAILABLE_TEXT = "key cannot be read or saved yet";

export class KeyUnavailableError extends Error {
  constructor(public readonly store: string, public readonly cause?: unknown) {
    const named = cause as { name?: unknown; message?: unknown } | null | undefined;
    const why = typeof named?.name === "string" ? `: ${named.name}: ${String(named.message ?? "")}` : "";
    super(`the ${store} ${KEY_UNAVAILABLE_TEXT}${why}`);
    this.name = "KeyUnavailableError";
  }
}

export type Claimed<T> = Readonly<{ found: T } | { created: true }>;

/**
 * One readwrite transaction over `records`: hands every record to `decide`, with whether each key is present even when
 * its value cannot be read (a count does not read the value). `decide` returns the records to read back, or the
 * records to write, or "unavailable".
 */
export function claimRecords<T>(
  db: IDBDatabase,
  storeName: string,
  ids: readonly string[],
  decide: (read: readonly unknown[], present: readonly boolean[]) => { keep: T } | { write: readonly unknown[] } | "unavailable",
): Promise<Claimed<T>> {
  return new Promise((resolve, reject) => {
    let outcome: Claimed<T> | null = null;
    let refused: unknown = null;
    let tx: IDBTransaction;
    try {
      tx = db.transaction(storeName, "readwrite");
    } catch (error) {
      reject(error);
      return;
    }
    const store = tx.objectStore(storeName);
    const counts = ids.map((id) => store.count(id));
    const reads = ids.map((id) => store.get(id));
    const unreadable = (cause?: unknown) => {
      refused = new KeyUnavailableError(storeName, cause);
      try {
        tx.abort();
      } catch {
      }
    };
    reads.forEach((req) => {
      req.onerror = (event) => {
        event.preventDefault();
        unreadable(req.error);
      };
    });
    reads[reads.length - 1].onsuccess = () => {
      if (refused) return;
      const read = reads.map((req) => req.result);
      const present = counts.map((req) => req.result > 0);
      const decision = decide(read, present);
      if (decision === "unavailable") return unreadable();
      if ("keep" in decision) {
        outcome = { found: decision.keep };
        return;
      }
      try {
        decision.write.forEach((value, i) => store.put(value, ids[i]));
        outcome = { created: true };
      } catch (error) {
        unreadable(error);
      }
    };
    tx.oncomplete = () => (outcome ? resolve(outcome) : reject(refused ?? new KeyUnavailableError(storeName)));
    tx.onabort = () => reject(refused ?? new KeyUnavailableError(storeName, tx.error));
  });
}

/** Reads `ids` in one readonly transaction; a value that cannot be read comes back undefined. */
export function peekRecords(db: IDBDatabase, storeName: string, ids: readonly string[]): Promise<unknown[]> {
  return new Promise((resolve) => {
    const none = () => resolve(ids.map(() => undefined));
    try {
      const store = db.transaction(storeName, "readonly").objectStore(storeName);
      const reads = ids.map((id) => store.get(id));
      reads.forEach((req) => {
        req.onerror = (event) => {
          event.preventDefault();
          none();
        };
      });
      reads[reads.length - 1].onsuccess = () => resolve(reads.map((req) => req.result));
    } catch {
      none();
    }
  });
}

export const KEY_RETRY_DELAYS_MS = [500, 1000, 2000, 4000];

export type RetryDeps = Readonly<{
  sleep(ms: number): Promise<void>;
  visible(): Promise<void>;
}>;

const pageVisible = (): Promise<void> =>
  typeof document === "undefined" || document.visibilityState !== "hidden"
    ? Promise.resolve()
    : new Promise((resolve) => {
        const seen = () => {
          if (document.visibilityState === "hidden") return;
          document.removeEventListener("visibilitychange", seen);
          resolve();
        };
        document.addEventListener("visibilitychange", seen);
      });

export const realRetryDeps: RetryDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  visible: pageVisible,
};

/** Runs `work` again while the key is unreadable: each try waits a longer pause, then for a visible page, then gives up. */
export async function retryWhileKeyUnavailable<T>(
  work: () => Promise<T>,
  delays: readonly number[] = KEY_RETRY_DELAYS_MS,
  deps: RetryDeps = realRetryDeps,
): Promise<T> {
  const tryAt = async (attempt: number): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof KeyUnavailableError) || attempt >= delays.length) throw error;
      // @story-line web.boot.key-retry
      await deps.sleep(delays[attempt]);
      await deps.visible();
      return tryAt(attempt + 1);
    }
  };
  return tryAt(0);
}
