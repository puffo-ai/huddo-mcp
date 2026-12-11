import { CoreRequestError } from "../../../http/types";
import { KEY_UNAVAILABLE_TEXT } from "../../../utils/key-slot";

/** The one code for a browser that can't run Huddo's runtime; screens map it in src/huddo/error-text.ts. */
export const BROWSER_UNSUPPORTED = "browser_unsupported";

export const browserUnsupported = (what: string): CoreRequestError =>
  new CoreRequestError(BROWSER_UNSUPPORTED, `${what}: no runtime can start in this browser`);

/** `storage`: the browser refused the runtime's files, as a private tab does. */
export type BrowserFailure = Readonly<{ storage: boolean }>;

const STORAGE_REFUSED = /\blocal_storage_failed\b/;

let failure: BrowserFailure | null = null;
const listeners = new Set<() => void>();

function publish(next: BrowserFailure | null): void {
  if (next?.storage === failure?.storage && (next === null) === (failure === null)) return;
  failure = next;
  for (const listener of [...listeners]) listener();
}

/**
 * A closed tab's Worker still holds the runtime's database, or its stored key cannot be read yet (a locked Keychain):
 * a restart or an unlock fixes it, another browser does not help.
 */
/** Which of the two a start that failed this way counts (#1494), or null for any other failure. */
export function storageLockReason(detail: string): "storage_locked" | "key_unavailable" | null {
  if (/\bNoModificationAllowedError\b/.test(detail)) return "storage_locked";
  return detail.includes(KEY_UNAVAILABLE_TEXT) ? "key_unavailable" : null;
}

/** Records that the runtime can't start here; `detail` is the runtime's or the probe's reason. */
export function reportBrowserFailure(detail: string): void {
  publish({ storage: (failure?.storage ?? false) || STORAGE_REFUSED.test(detail) });
}

/** A runtime answered after all, so the browser works. */
export function clearBrowserFailure(): void {
  publish(null);
}

export function browserFailure(): BrowserFailure | null {
  return failure;
}

export function subscribeBrowserFailure(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
