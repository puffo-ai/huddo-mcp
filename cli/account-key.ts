import type { CryptoOps } from "../src/http/types";
import { ACCOUNT_WHISPER_KEY_VERSION, issueAccountWhisperKey, verifyAccountWhisperKey } from "../src/shared/account-whisper-key";
import type { Account } from "./runtime";

/** What the daemon did about this identity's account whisper key at start. */
export type AccountKeyOutcome = "present" | "published" | "kept" | "conflict" | "refused" | "unavailable";

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
};

/**
 * Publishes the account whisper key of `acct` when the server has none that checks out with this identity's root key.
 * Every device derives the same key from the root seed, so two devices that publish at once send the same key. A
 * refusal or no answer is logged by the caller and tried again at the next start.
 */
// @story cli.daemon.publish-account-key
export async function publishAccountKey(crypto: CryptoOps, acct: Account, now = Date.now()): Promise<AccountKeyOutcome> {
  const { slug, root_secret_key: rootSeed } = acct.identity;
  const record = issueAccountWhisperKey(crypto, rootSeed, slug, ACCOUNT_WHISPER_KEY_VERSION, now);
  let stored: unknown[];
  try {
    // @story-line cli.daemon.check-account-key
    const answer = await acct.http.get<{ account_keys?: unknown[] }>(`/certs/active?slugs=${encodeURIComponent(slug)}`);
    stored = answer.account_keys ?? [];
  } catch (error) {
    if (statusOf(error) !== 404) return "unavailable";
    stored = [];
  }
  const present = stored.some((key) => {
    const opened = verifyAccountWhisperKey(crypto, key, record.root_public_key, slug);
    return opened !== null && crypto.base64urlEncode(opened) === record.public_key && (key as { version?: unknown }).version === record.version;
  });
  if (present) return "present";
  try {
    const answer = await acct.http.post<{ stored?: boolean }>("/certs/account-whisper-key", { ...record });
    return answer.stored === false ? "kept" : "published";
  } catch (error) {
    const status = statusOf(error);
    if (status === 409) return "conflict";
    if (status === 400 || status === 403) return "refused";
    return "unavailable";
  }
}
