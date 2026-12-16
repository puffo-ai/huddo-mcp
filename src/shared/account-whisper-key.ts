import type { CryptoOps } from "../http/types";

/** The `type` of a root-signed account whisper key record. */
export const ACCOUNT_WHISPER_KEY_TYPE = "huddo-account-whisper-key/v1";
/** The newest account whisper key version this build derives and opens. */
export const ACCOUNT_WHISPER_KEY_VERSION = 1;

/** An account whisper key whose root signature checked out with its identity certificate. */
export interface WhisperAccount {
  slug: string;
  version: number;
  public_key: Uint8Array;
}

export interface AccountWhisperKeyRecord {
  type: string;
  slug: string;
  version: number;
  root_public_key: string;
  public_key: string;
  issued_at: number;
  signature: string;
}

const encoder = new TextEncoder();
const SALT = encoder.encode("huddo-account-whisper-key");
const BLOCK = 64;

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function hmacSha256(crypto: CryptoOps, key: Uint8Array, message: Uint8Array): Uint8Array {
  const k = new Uint8Array(BLOCK);
  // The salt and the PRK are shorter than one block, so HMAC uses the key as it is.
  k.set(key);
  const inner = k.map((b) => b ^ 0x36);
  const outer = k.map((b) => b ^ 0x5c);
  return crypto.sha256(concat(outer, crypto.sha256(concat(inner, message))));
}

/** HKDF-SHA256 (RFC 5869) for one 32-byte output, the same as core's `account_whisper_secret`. */
function hkdf32(crypto: CryptoOps, ikm: Uint8Array, salt: Uint8Array, info: Uint8Array): Uint8Array {
  const prk = hmacSha256(crypto, salt, ikm);
  return hmacSha256(crypto, prk, concat(info, new Uint8Array([1])));
}

/** The X25519 secret of the account whisper key `version`, from the 32-byte root seed. */
export function accountWhisperSecret(crypto: CryptoOps, rootSeed: Uint8Array, version: number): Uint8Array {
  if (!Number.isInteger(version) || version < 1) throw new Error("account whisper key version must be 1 or higher");
  return hkdf32(crypto, rootSeed, SALT, encoder.encode(`huddo-account-whisper-key/v${version}`));
}

export function accountWhisperPublicKey(crypto: CryptoOps, rootSeed: Uint8Array, version: number): Uint8Array {
  const secret = accountWhisperSecret(crypto, rootSeed, version);
  try {
    return crypto.kemPublicKeyFromSecret(secret);
  } finally {
    secret.fill(0);
  }
}

function signedBytes(crypto: CryptoOps, record: Omit<AccountWhisperKeyRecord, "signature">): Uint8Array {
  const { type, slug, version, root_public_key, public_key, issued_at } = record;
  return crypto.canonicalizeForSigning(JSON.stringify({ type, slug, version, root_public_key, public_key, issued_at }));
}

/** The root-signed record that `POST /certs/account-whisper-key` takes. */
export function issueAccountWhisperKey(
  crypto: CryptoOps,
  rootSeed: Uint8Array,
  slug: string,
  version: number,
  issuedAt: number,
): AccountWhisperKeyRecord {
  const unsigned = {
    type: ACCOUNT_WHISPER_KEY_TYPE,
    slug,
    version,
    root_public_key: crypto.base64urlEncode(crypto.ed25519PublicKeyFromSecret(rootSeed)),
    public_key: crypto.base64urlEncode(accountWhisperPublicKey(crypto, rootSeed, version)),
    issued_at: issuedAt,
  };
  return { ...unsigned, signature: crypto.base64urlEncode(crypto.ed25519Sign(rootSeed, signedBytes(crypto, unsigned))) };
}

/**
 * The account whisper public key of `record` when it is for `slug` and its signature checks out with `rootPublicKey`,
 * the root key of the slug's identity certificate; never the `root_public_key` inside the record. `null` otherwise.
 */
export function verifyAccountWhisperKey(
  crypto: CryptoOps,
  record: unknown,
  rootPublicKey: string,
  slug: string,
): Uint8Array | null {
  if (!record || typeof record !== "object") return null;
  const r = record as Partial<AccountWhisperKeyRecord>;
  if (r.type !== ACCOUNT_WHISPER_KEY_TYPE || r.slug !== slug) return null;
  if (typeof r.version !== "number" || !Number.isInteger(r.version) || r.version < 1) return null;
  if (r.root_public_key !== rootPublicKey || typeof r.public_key !== "string" || typeof r.signature !== "string") return null;
  if (typeof r.issued_at !== "number") return null;
  try {
    crypto.ed25519Verify(
      crypto.base64urlDecode(rootPublicKey),
      signedBytes(crypto, r as AccountWhisperKeyRecord),
      crypto.base64urlDecode(r.signature),
    );
    const key = crypto.base64urlDecode(r.public_key);
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

function selfSigned(crypto: CryptoOps, cert: Record<string, unknown>, root: string): boolean {
  if (typeof cert.self_signature !== "string") return false;
  try {
    crypto.ed25519Verify(crypto.base64urlDecode(root), crypto.canonicalizeForSigning(JSON.stringify(cert)), crypto.base64urlDecode(cert.self_signature));
    return true;
  } catch {
    return false;
  }
}

/** `root` when `certs` has an identity certificate with that root key that signs itself, else null. */
export function identityRootFor(crypto: CryptoOps, certs: readonly unknown[], root: unknown): string | null {
  if (typeof root !== "string") return null;
  const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object";
  return certs.some((c) => isRecord(c) && c.type === "identity_cert" && c.root_public_key === root && selfSigned(crypto, c, root)) ? root : null;
}
