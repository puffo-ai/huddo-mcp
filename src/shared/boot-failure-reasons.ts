// Plain code with no browser globals, so the event Function (client/web/huddo-event.ts) can import it.

/**
 * Why a start failed (#1494): `boot_failed` carries one of these and nothing else about the error. A new type is one
 * more entry here; the event Function refuses any other value.
 */
export const BOOT_FAILURE_REASONS = [
  // Before the first render (main.tsx).
  "page_timeout",
  "keystore_timeout",
  "crypto_timeout",
  "storage_timeout",
  "key_unavailable",
  "chat_store",
  "storage_blocked",
  "storage_full",
  "storage_busy",
  "module_load",
  "network",
  // The account's core session.
  "core_timeout",
  "core_start",
  "worker_load",
  "no_web_locks",
  "storage_locked",
  "no_session",
  "keys_lost",
  "session_start",
  // After the first render: the loading screen stayed up for the whole cap (#1491).
  "loading_timeout",
  "unknown",
] as const;
export type BootFailureReason = (typeof BOOT_FAILURE_REASONS)[number];
