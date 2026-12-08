import { IDB_REQUEST_TIMEOUT_MS } from "./idb-open";

export function requestPersistence(limitMs = IDB_REQUEST_TIMEOUT_MS): Promise<boolean> {
  const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
  if (!storage?.persist) return Promise.resolve(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    new Promise<boolean>((resolve) => resolve(storage.persist())),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(resolve, limitMs, false);
    }),
  ])
    .catch(() => false)
    .finally(() => clearTimeout(timer));
}
