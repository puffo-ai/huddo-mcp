import type { CryptoOps } from "../../http/types";
import { CoreRequestError, HttpError, HttpTimeoutError } from "../../http/types";
import type { PuffoHttpClient } from "../../http/client";
import type { AttachmentReference } from "../../features/attachments/domain/attachment";
import { imageSize } from "../../features/attachments/domain/image-size";
import { MAX_ATTACHMENT_BYTES, isStreamedAttachment } from "../../features/attachments/domain/attachment";
import {
  BlobDownloadError,
  downloadLargeAttachment,
  isTransientStatus,
  uploadLargeAttachment,
  type LargeAttachmentProgress,
} from "./large-attachments";
export {
  ATTACHMENT_CONTENT_TYPE,
  isAttachmentsContentType,
  parseAttachmentsContent,
} from "../../features/attachments/domain/attachment";
export type { AttachmentsContent } from "../../features/attachments/domain/attachment";

const AAD_LABEL = new TextEncoder().encode("puffo/attachment/v1");
const CORE_BLOB_AAD = new TextEncoder().encode("puffo/blob/v1");
const USE_CORE_BLOB_AAD_FOR_NEW_UPLOADS = false;

export type AttachmentMeta = AttachmentReference;
export type PreparedAttachmentUpload = {
  ciphertext: Uint8Array;
  metadata: Omit<AttachmentMeta, "blob_id">;
};

const TEXT = new TextEncoder();

function buildAad(filename: string, mimeType: string): Uint8Array {
  const fname = TEXT.encode(filename);
  const mime = TEXT.encode(mimeType);
  const out = new Uint8Array(AAD_LABEL.length + 1 + mime.length + 1 + fname.length);
  let off = 0;
  out.set(AAD_LABEL, off); off += AAD_LABEL.length;
  out[off++] = 0;
  out.set(mime, off); off += mime.length;
  out[off++] = 0;
  out.set(fname, off);
  return out;
}

export async function prepareAttachmentUpload(
  crypto: CryptoOps,
  file: File,
  suppliedPlaintext?: Uint8Array,
): Promise<PreparedAttachmentUpload> {
  const plaintext = suppliedPlaintext ?? new Uint8Array(await file.arrayBuffer());
  const key = crypto.generateRandomBytes(32);
  const nonce = crypto.generateRandomBytes(12);
  const mimeType = file.type || "application/octet-stream";
  const filename = file.name || "attachment";
  const aad = USE_CORE_BLOB_AAD_FOR_NEW_UPLOADS
    ? CORE_BLOB_AAD
    : buildAad(filename, mimeType);
  const ciphertext = crypto.aeadSeal(key, nonce, plaintext, aad);
  const contentKey = crypto.base64urlEncode(key);
  const aeadNonce = crypto.base64urlEncode(nonce);
  const sha256 = crypto.base64urlEncode(crypto.sha256(plaintext));
  const size = mimeType.startsWith("image/") ? imageSize(plaintext) : null;
  return {
    ciphertext,
    metadata: {
      filename,
      mime_type: mimeType,
      size: file.size,
      key: contentKey,
      nonce: aeadNonce,
      type: "file_reference",
      version: 1,
      content_type: mimeType,
      size_bytes: file.size,
      content_key: contentKey,
      aead_nonce: aeadNonce,
      sha256,
      ...(size ? { width: size.width, height: size.height } : {}),
    },
  };
}

export async function encryptAndUploadAttachment(
  crypto: CryptoOps,
  http: PuffoHttpClient,
  file: File,
  transactionId?: string,
  loadPrepared?: (
    transactionId: string,
    create: () => Promise<PreparedAttachmentUpload>,
  ) => Promise<PreparedAttachmentUpload>,
  suppliedPlaintext?: Uint8Array,
  onProgress?: (progress: LargeAttachmentProgress) => void,
): Promise<AttachmentMeta> {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    if (!crypto.blobStream) throw new Error("large attachments need the wasm crypto build");
    return uploadLargeAttachment(crypto.blobStream, http, file, onProgress);
  }
  const create = () => prepareAttachmentUpload(crypto, file, suppliedPlaintext);
  const prepared = transactionId && loadPrepared
    ? await loadPrepared(transactionId, create)
    : await create();
  // @story-line core.upload.small
  const resp = await http.postBytes<{ blob_id: string; size_bytes: number }>(
    transactionId
      ? `/blobs/upload?transaction_id=${encodeURIComponent(transactionId)}`
      : "/blobs/upload",
    prepared.ciphertext,
  );
  return {
    blob_id: resp.blob_id,
    ...prepared.metadata,
  };
}

// A 404 may be a blob that is still uploading; other failures back off, with jitter so many failed files don't retry
// in step. Four tries at most, so a download that can't work fails within about 7 s of waits (15 s on 404s).
const MISSING_WAIT_MS = 5_000;
const TRANSIENT_WAITS_MS = [1_000, 2_000, 4_000];
const MAX_TRIES = TRANSIENT_WAITS_MS.length + 1;
// Retries across all downloads share these, so a room of failing pictures doesn't flood a server that is already
// failing. First tries don't wait for one.
const RETRY_SLOTS = 3;

/**
 * How long one try of a blob GET may take. Through the core transport this covers the whole body, so it grows with
 * the file: 15 s, plus 1 s per 250 KB.
 */
export function blobTimeoutMs(sizeBytes: number): number {
  return 15_000 + Math.ceil(sizeBytes / 250_000) * 1_000;
}

export type DownloadFailure = "missing" | "transient" | "body" | "final";

/** What a failed blob download was, for deciding whether to try it again. */
export function downloadFailure(err: unknown): DownloadFailure {
  const status = err instanceof HttpError || err instanceof CoreRequestError || err instanceof BlobDownloadError ? err.status : undefined;
  if (status === 404) return "missing";
  if (status !== undefined) return isTransientStatus(status) ? "transient" : "final";
  if (err instanceof BlobDownloadError) return "body";
  // A fetch that never got an answer throws a TypeError; the core transport says "network_unavailable".
  if (err instanceof HttpTimeoutError || err instanceof TypeError) return "transient";
  if (err instanceof CoreRequestError && err.code === "network_unavailable") return "transient";
  return "final";
}

let retriesRunning = 0;
const retriesWaiting: (() => void)[] = [];

function takeRetrySlot(): Promise<void> {
  if (retriesRunning < RETRY_SLOTS) {
    retriesRunning += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => retriesWaiting.push(resolve));
}

function giveRetrySlot() {
  // Handed straight to the next retry, so a new one can't take it in between.
  const next = retriesWaiting.shift();
  if (next) next();
  else retriesRunning -= 1;
}

// @story core.download.retry
async function withRetries<T>(download: () => Promise<T>): Promise<T> {
  let bodyRetried = false;
  for (let tries = 1; ; tries += 1) {
    const retry = tries > 1;
    if (retry) await takeRetrySlot();
    let error: unknown;
    try {
      return await download();
    } catch (err) {
      error = err;
    } finally {
      if (retry) giveRetrySlot();
    }
    const failure = downloadFailure(error);
    // A body that didn't open is tried once more: a cut-off one heals, a corrupt one fails again the same way.
    const again = tries < MAX_TRIES && (failure === "missing" || failure === "transient" || (failure === "body" && !bodyRetried));
    // @story-line cli.download.blob-missing
    if (!again) throw error;
    if (failure === "body") bodyRetried = true;
    const wait = failure === "missing" ? MISSING_WAIT_MS : TRANSIENT_WAITS_MS[tries - 1] * (0.5 + Math.random());
    await new Promise((r) => setTimeout(r, wait));
  }
}

export async function downloadAndDecryptAttachment(
  crypto: CryptoOps,
  http: PuffoHttpClient,
  meta: AttachmentMeta,
): Promise<Uint8Array> {
  if (isStreamedAttachment(meta)) {
    const blobStream = crypto.blobStream;
    if (!blobStream) throw new Error("large attachments need the wasm crypto build");
    // @story-line core.download.big-again
    return withRetries(async () => {
      const out = new Uint8Array(meta.size_bytes ?? meta.size);
      let offset = 0;
      await downloadLargeAttachment(blobStream, http, meta, (bytes) => {
        out.set(bytes, offset);
        offset += bytes.length;
      });
      return out;
    });
  }
  const path = `/blobs/${encodeURIComponent(meta.blob_id)}`;
  const timeoutMs = blobTimeoutMs(meta.size_bytes ?? meta.size);
  return withRetries(async () => openBlob(crypto, meta, await http.getBytes(path, { timeoutMs })));
}

function openBlob(crypto: CryptoOps, meta: AttachmentMeta, ciphertext: Uint8Array): Uint8Array {
  const canonicalKey = meta.content_key ?? meta.key;
  const canonicalNonce = meta.aead_nonce ?? meta.nonce;
  const key = crypto.base64urlDecode(canonicalKey);
  const nonce = crypto.base64urlDecode(canonicalNonce);
  const legacyAad = buildAad(meta.filename, meta.mime_type);
  const aadCandidates = meta.type === "file_reference" && meta.content_key && meta.aead_nonce
    ? [CORE_BLOB_AAD, legacyAad]
    : [legacyAad];
  let plaintext: Uint8Array | null = null;
  let lastOpenErr: unknown;
  for (const aad of aadCandidates) {
    try {
      plaintext = crypto.aeadOpen(key, nonce, ciphertext, aad);
      break;
    } catch (err) {
      lastOpenErr = err;
    }
  }
  if (!plaintext) throw new BlobDownloadError(`attachment ${meta.blob_id} failed decryption`, undefined, { cause: lastOpenErr });
  if (meta.sha256) {
    const actual = crypto.base64urlEncode(crypto.sha256(plaintext));
    if (actual !== meta.sha256) throw new BlobDownloadError(`attachment ${meta.blob_id} failed sha256 verification`);
  }
  return plaintext;
}
