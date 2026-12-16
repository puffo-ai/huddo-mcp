export type CoreWhisperDevice = Readonly<{ slug: string; device_id: string; kem_public_key: Uint8Array }>;

export type CoreDeviceSealed = Readonly<{
  enc: Uint8Array;
  info: Uint8Array;
  keyAad: Uint8Array;
  sealedKey: Uint8Array;
  nonce: Uint8Array;
  aad: Uint8Array;
  ciphertext: Uint8Array;
}>;

export type CoreWhisperAccount = Readonly<{ slug: string; version: number; public_key: Uint8Array }>;

/** What core did about this account's whisper key at start. */
export type CoreAccountKeyOutcome = Readonly<{
  outcome: "present" | "published" | "kept" | "conflict" | "refused" | "unavailable";
  reason?: string;
}>;

export type CoreWhisperKeys = Readonly<{
  localDeviceId(): Promise<string | null>;
  devices(slugs: readonly string[]): Promise<CoreWhisperDevice[]>;
  /** The active devices and the account whisper keys that checked out, from one `/certs/active` ask. */
  whisperKeys?(slugs: readonly string[]): Promise<{ devices: CoreWhisperDevice[]; accounts: CoreWhisperAccount[] }>;
  openSealed(sealed: CoreDeviceSealed): Promise<Uint8Array>;
  openAccountSealed?(version: number, sealed: CoreDeviceSealed): Promise<Uint8Array>;
  /** Publishes this account's whisper key when the server has none that checks out. */
  ensureAccountKey?(): Promise<CoreAccountKeyOutcome>;
}>;

let installed: CoreWhisperKeys | null = null;
const listeners = new Set<() => void>();

export function installCoreWhisperKeys(port: CoreWhisperKeys | null): void {
  installed = port;
  for (const listener of [...listeners]) listener();
}

export function subscribeCoreWhisperKeys(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function coreWhisperKeys(): CoreWhisperKeys | null {
  return installed;
}
