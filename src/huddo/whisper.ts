import type { CryptoOps } from "../http/types";
import { coreWhisperKeys, type CoreDeviceSealed } from "../application/runtime/core-whisper-port";
import { quoteOfContent, type MessageQuote } from "./message-quotes";
import { parseAttachmentsContent, type AttachmentReference } from "../features/attachments/domain/attachment";
import { shownKeyLines, shownTopic } from "./key-lines";
import { ACCOUNT_WHISPER_KEY_VERSION } from "../shared/account-whisper-key";

export const WHISPER_CONTENT_TYPE = "huddo/whisper/v1";

export interface WhisperKey {
  device_id: string;
  enc: string;
  key: string;
}

export interface WhisperContent {
  type: "whisper";
  to: string;
  nonce: string;
  ciphertext: string;
  keys: WhisperKey[];
  /** The content key sealed to the account whisper keys of the receiver and the sender. Older readers skip it. */
  account_keys?: WhisperAccountKey[];
}

export interface WhisperAccountKey {
  account: string;
  version: number;
  enc: string;
  key: string;
}

export type { WhisperAccount } from "../shared/account-whisper-key";
import type { WhisperAccount } from "../shared/account-whisper-key";

/** Why a whisper of this account did not open here; "pending" (CLI only) when a core or network error stopped it. */
export type WhisperUnopened = "no-key" | "newer-key" | "not-decrypted" | "pending";

export type WhisperOpenResult = Readonly<{ body: WhisperBody }> | Readonly<{ unopened: WhisperUnopened }>;

/** What a whisper says, sealed together: its text, its files, its key lines and topic and, like any message, at most one quote. */
export interface WhisperBody {
  text: string;
  quote?: MessageQuote;
  attachments?: AttachmentReference[];
  key_lines?: string[];
  topic?: string;
}

/** An opened whisper's quote, key lines and topic, under the names a row uses for them. */
export function whisperMarks(body: WhisperBody): { quote?: MessageQuote; keyLines?: string[]; messageTopic?: string } {
  return {
    ...(body.quote ? { quote: body.quote } : {}),
    ...(body.key_lines ? { keyLines: body.key_lines } : {}),
    ...(body.topic !== undefined ? { messageTopic: body.topic } : {}),
  };
}

export interface WhisperContext {
  spaceId: string;
  channelId: string;
  sender: string;
  to: string;
}

export interface WhisperDevice {
  device_id: string;
  kem_public_key: Uint8Array;
}

export type DeviceKemOpen = (enc: Uint8Array, info: Uint8Array, aad: Uint8Array, ciphertext: Uint8Array) => Uint8Array;
/** Opens a key sealed to this account's whisper key `version`. */
export type AccountKemOpen = (version: number, enc: Uint8Array, info: Uint8Array, aad: Uint8Array, ciphertext: Uint8Array) => Uint8Array;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const KEY_INFO = encoder.encode("huddo-whisper-key/v1");
const ACCOUNT_KEY_INFO = encoder.encode("huddo-whisper-account-key/v1");

function contentAad(ctx: WhisperContext): Uint8Array {
  return encoder.encode(JSON.stringify(["huddo-whisper/v1", ctx.spaceId, ctx.channelId, ctx.sender, ctx.to]));
}

function keyAad(ctx: WhisperContext, deviceId: string): Uint8Array {
  return encoder.encode(JSON.stringify(["huddo-whisper-key/v1", ctx.spaceId, ctx.channelId, ctx.sender, ctx.to, deviceId]));
}

function accountKeyAad(ctx: WhisperContext, account: string, version: number): Uint8Array {
  return encoder.encode(JSON.stringify(["huddo-whisper-account-key/v1", ctx.spaceId, ctx.channelId, ctx.sender, ctx.to, account, version]));
}

export function isWhisperContent(content: unknown): content is WhisperContent {
  if (!content || typeof content !== "object") return false;
  const c = content as Record<string, unknown>;
  return c.type === "whisper"
    && typeof c.to === "string"
    && typeof c.nonce === "string"
    && typeof c.ciphertext === "string"
    && Array.isArray(c.keys);
}

export function sealWhisper(
  crypto: CryptoOps,
  ctx: WhisperContext,
  body: string | WhisperBody,
  devices: readonly WhisperDevice[],
  accounts: readonly WhisperAccount[] = [],
): WhisperContent {
  if (devices.length === 0) throw new Error("No devices to whisper to");
  const { text, quote, attachments, key_lines, topic } = typeof body === "string" ? { text: body } : body;
  const contentKey = crypto.generateRandomBytes(32);
  const nonce = crypto.generateRandomBytes(12);
  const plain = JSON.stringify({ text, ...(quote ? { quotes: [quote] } : {}), ...(attachments?.length ? { attachments } : {}), ...(key_lines ? { key_lines } : {}), ...(topic !== undefined ? { topic } : {}) });
  const ciphertext = crypto.aeadSeal(contentKey, nonce, encoder.encode(plain), contentAad(ctx));
  const keys = devices.map((d) => {
    const sealed = crypto.hpkeSeal(d.kem_public_key, KEY_INFO, keyAad(ctx, d.device_id), contentKey);
    return { device_id: d.device_id, enc: crypto.base64urlEncode(sealed.enc), key: crypto.base64urlEncode(sealed.ciphertext) };
  });
  const accountKeys = accounts.map((a) => {
    const sealed = crypto.hpkeSeal(a.public_key, ACCOUNT_KEY_INFO, accountKeyAad(ctx, a.slug, a.version), contentKey);
    return { account: a.slug, version: a.version, enc: crypto.base64urlEncode(sealed.enc), key: crypto.base64urlEncode(sealed.ciphertext) };
  });
  contentKey.fill(0);
  return {
    type: "whisper",
    to: ctx.to,
    nonce: crypto.base64urlEncode(nonce),
    ciphertext: crypto.base64urlEncode(ciphertext),
    keys,
    ...(accountKeys.length ? { account_keys: accountKeys } : {}),
  };
}

type WhisperSlot = Readonly<{ full: WhisperContext; enc: Uint8Array; aad: Uint8Array; key: Uint8Array }>;

function whisperSlot(
  crypto: CryptoOps,
  content: WhisperContent,
  ctx: Omit<WhisperContext, "to">,
  deviceId: string,
): WhisperSlot | null {
  const slot = content.keys.find((k) => k?.device_id === deviceId);
  if (!slot) return null;
  const full = { ...ctx, to: content.to };
  return {
    full,
    enc: crypto.base64urlDecode(slot.enc),
    aad: keyAad(full, deviceId),
    key: crypto.base64urlDecode(slot.key),
  };
}

type AccountSlot = WhisperSlot & Readonly<{ version: number }>;

/** The newest `account_keys` entry for `account`, or null. */
function accountSlot(
  crypto: CryptoOps,
  content: WhisperContent,
  ctx: Omit<WhisperContext, "to">,
  account: string,
): AccountSlot | null {
  const entries = Array.isArray(content.account_keys)
    ? content.account_keys.filter((k) => k?.account === account && typeof k.version === "number")
    : [];
  if (!entries.length) return null;
  const entry = entries.reduce((a, b) => (b.version > a.version ? b : a));
  const full = { ...ctx, to: content.to };
  return {
    full,
    version: entry.version,
    enc: crypto.base64urlDecode(entry.enc),
    aad: accountKeyAad(full, account, entry.version),
    key: crypto.base64urlDecode(entry.key),
  };
}

function whisperBody(plain: Uint8Array): WhisperBody | null {
  const parsed = JSON.parse(decoder.decode(plain)) as { text?: unknown };
  if (typeof parsed.text !== "string") return null;
  const quote = quoteOfContent(parsed);
  const attachments = parseAttachmentsContent({ text: parsed.text, attachments: (parsed as { attachments?: unknown }).attachments ?? [] })?.attachments ?? [];
  const keyLines = shownKeyLines(parsed.text, parsed);
  const topic = shownTopic(parsed.text, parsed);
  return {
    text: parsed.text,
    ...(quote ? { quote } : {}),
    ...(attachments.length ? { attachments } : {}),
    // An empty list stays: an edit with it shows no key lines, where one without the field keeps the old ones.
    ...(Array.isArray((parsed as { key_lines?: unknown }).key_lines) ? { key_lines: keyLines } : {}),
    ...(topic !== undefined ? { topic } : {}),
  };
}

function decryptWhisper(crypto: CryptoOps, content: WhisperContent, full: WhisperContext, contentKey: Uint8Array): WhisperBody | null {
  const plain = crypto.aeadOpen(
    contentKey,
    crypto.base64urlDecode(content.nonce),
    crypto.base64urlDecode(content.ciphertext),
    contentAad(full),
  );
  contentKey.fill(0);
  return whisperBody(plain);
}

export function openWhisper(
  crypto: CryptoOps,
  content: WhisperContent,
  ctx: Omit<WhisperContext, "to">,
  deviceId: string,
  openKem: DeviceKemOpen,
): WhisperBody | null {
  const opened = openWhisperResult(crypto, content, ctx, deviceId, openKem);
  return "body" in opened ? opened.body : null;
}

/**
 * Opens with this account's `account_keys` entry first, then this device's entry in `keys`, and says why when
 * neither opens. Without `account`, only the device entry is tried.
 */
export function openWhisperResult(
  crypto: CryptoOps,
  content: WhisperContent,
  ctx: Omit<WhisperContext, "to">,
  deviceId: string,
  openKem: DeviceKemOpen,
  account?: Readonly<{ slug: string; open: AccountKemOpen }>,
): WhisperOpenResult {
  let newer = false;
  let tried = false;
  // A local open: an error with a code other than crypto_failure (a core or network error of the opener) leaves the
  // whisper pending; any other error means the key or the text does not decrypt or decode.
  const local = <T>(step: () => T): T => {
    try {
      return step();
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      throw typeof code === "string" && code !== "crypto_failure" ? error : cryptoFailure(error);
    }
  };
  try {
    if (account) {
      try {
        const slot = local(() => accountSlot(crypto, content, ctx, account.slug));
        if (slot && slot.version > ACCOUNT_WHISPER_KEY_VERSION) newer = true;
        else if (slot) {
          tried = true;
          const body = local(() => decryptWhisper(crypto, content, slot.full, account.open(slot.version, slot.enc, ACCOUNT_KEY_INFO, slot.aad, slot.key)));
          if (body) return { body };
        }
      } catch (error) {
        if (!decryptFailed(error)) throw error;
        tried = true;
      }
    }
    try {
      const slot = local(() => whisperSlot(crypto, content, ctx, deviceId));
      if (slot) {
        tried = true;
        const body = local(() => decryptWhisper(crypto, content, slot.full, openKem(slot.enc, KEY_INFO, slot.aad, slot.key)));
        if (body) return { body };
      }
    } catch (error) {
      if (!decryptFailed(error)) throw error;
      tried = true;
    }
  } catch {
    return { unopened: "pending" };
  }
  return { unopened: tried ? "not-decrypted" : newer ? "newer-key" : "no-key" };
}

export type WhisperKeys = Readonly<{
  localDeviceId(): Promise<string | null>;
  openSealed(sealed: CoreDeviceSealed): Promise<Uint8Array>;
  /** Opens a body whose key is sealed to this account's whisper key `version`; core holds the root seed. */
  openAccountSealed?(version: number, sealed: CoreDeviceSealed): Promise<Uint8Array>;
}>;

export async function openWhisperWith(
  crypto: CryptoOps,
  content: WhisperContent,
  ctx: Omit<WhisperContext, "to">,
  keys: WhisperKeys,
  account?: string | null,
): Promise<WhisperBody | null> {
  try {
    const opened = await openWhisperWithResult(crypto, content, ctx, keys, account);
    return "body" in opened ? opened.body : null;
  } catch {
    return null;
  }
}

/**
 * Only a key or a text that does not decrypt or decode is "did not open": core answers it with `crypto_failure`, and
 * this file marks its own parsing and decryption the same way. Any other error (a core timeout, a leader change, a
 * closed channel, no network) is not: the caller leaves the whisper to be tried again.
 */
function decryptFailed(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "crypto_failure";
}

function cryptoFailure(cause: unknown): Error {
  return Object.assign(new Error("whisper did not decrypt", { cause }), { code: "crypto_failure" });
}

/** Runs a step that only reads the content or the opened text: its errors mean the whisper does not decode. */
function decoding<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    throw cryptoFailure(error);
  }
}

/** `openWhisperResult` through core: the keys never leave it. `account` is the slug whose entry core can open. */
// @story web.chat.whisper-open
export async function openWhisperWithResult(
  crypto: CryptoOps,
  content: WhisperContent,
  ctx: Omit<WhisperContext, "to">,
  keys: WhisperKeys,
  account?: string | null,
): Promise<WhisperOpenResult> {
  const sealedWith = (slot: WhisperSlot, info: Uint8Array): CoreDeviceSealed => ({
    enc: slot.enc,
    info,
    keyAad: slot.aad,
    sealedKey: slot.key,
    nonce: crypto.base64urlDecode(content.nonce),
    aad: contentAad(slot.full),
    ciphertext: crypto.base64urlDecode(content.ciphertext),
  });
  let newer = false;
  let tried = false;
  if (account && keys.openAccountSealed) {
    try {
      const slot = decoding(() => accountSlot(crypto, content, ctx, account));
      if (slot && slot.version > ACCOUNT_WHISPER_KEY_VERSION) newer = true;
      else if (slot) {
        tried = true;
        const plain = await keys.openAccountSealed(slot.version, decoding(() => sealedWith(slot, ACCOUNT_KEY_INFO)));
        const body = decoding(() => whisperBody(plain));
        if (body) return { body };
      }
    } catch (error) {
      if (!decryptFailed(error)) throw error;
      tried = true;
    }
  }
  try {
    const deviceId = await keys.localDeviceId();
    const slot = deviceId ? decoding(() => whisperSlot(crypto, content, ctx, deviceId)) : null;
    if (slot) {
      tried = true;
      const plain = await keys.openSealed(decoding(() => sealedWith(slot, KEY_INFO)));
      const body = decoding(() => whisperBody(plain));
      if (body) return { body };
    }
  } catch (error) {
    if (!decryptFailed(error)) throw error;
    tried = true;
  }
  return { unopened: tried ? "not-decrypted" : newer ? "newer-key" : "no-key" };
}

/** Opens whispers through core in the background and remembers each result by row id. */
export function createWhisperTextCache(crypto: CryptoOps, onOpened: () => void, account?: string) {
  const texts = new Map<string, WhisperBody | null>();
  const unopened = new Map<string, WhisperUnopened>();
  const sent = new Map<string, WhisperBody>();
  const opening = new Set<string>();
  return {
    /** Why a whisper of this account that was tried did not open; undefined while it opens or when it opened. */
    unopened(id: string): WhisperUnopened | undefined {
      return unopened.get(id);
    },
    /** The plaintext of a whisper this page just sealed, so its stored copy shows at once. */
    remember(content: WhisperContent, body: WhisperBody): void {
      sent.set(content.nonce, body);
    },
    body(id: string, content: WhisperContent, ctx: Omit<WhisperContext, "to">): WhisperBody | null | undefined {
      const known = texts.has(id) ? texts.get(id) : sent.get(content.nonce);
      if (known !== undefined) return known;
      const keys = coreWhisperKeys();
      if (keys && !opening.has(id)) {
        opening.add(id);
        void openWhisperWithResult(crypto, content, ctx, keys, account)
          .then(
            (opened) => {
              if ("body" in opened) texts.set(id, opened.body);
              else {
                texts.set(id, null);
                unopened.set(id, opened.unopened);
              }
              onOpened();
            },
            // A core or network error caches nothing: the next render tries again.
            () => undefined,
          )
          .finally(() => opening.delete(id));
      }
      return undefined;
    },
  };
}

function readyWhisperKeys() {
  const keys = coreWhisperKeys();
  if (!keys) throw new Error("The core runtime is not ready yet");
  return keys;
}

export async function whisperDevices(slugs: readonly string[]): Promise<WhisperDevice[]> {
  return readyWhisperKeys().devices(slugs.filter(Boolean));
}

/**
 * Seals `body` for the recipient's and the sender's devices and for their account whisper keys. Core asks
 * `/certs/active` on each send and checks each key with the root key of its identity certificate.
 */
export async function sealWhisperForRoom(crypto: CryptoOps, ctx: WhisperContext, body: string | WhisperBody): Promise<WhisperContent> {
  const keys = readyWhisperKeys();
  const slugs = [ctx.to, ctx.sender].filter(Boolean);
  if (!keys.whisperKeys) return sealWhisper(crypto, ctx, body, await keys.devices(slugs));
  // @story-line web.whisper.devices
  const { devices, accounts } = await keys.whisperKeys(slugs);
  // @story-line web.whisper.seal-account-keys
  return sealWhisper(crypto, ctx, body, devices, accounts);
}

/** What a whisper says past its leading "@slug": the composer's serialized text, as sent and as checked before Send. */
export function textAfterWhisperTarget(text: string, to: string): string {
  return text.slice(`@${to}`.length).trim();
}

export function leadingWhisperTarget(
  text: string,
  mentions: readonly { start: number; slug: string }[],
  selfSlug: string | null,
): string | null {
  if (mentions.length !== 1) return null;
  const [only] = mentions;
  if (only.slug === selfSlug || only.slug === "all") return null;
  return text.slice(0, only.start).trim() === "" ? only.slug : null;
}
