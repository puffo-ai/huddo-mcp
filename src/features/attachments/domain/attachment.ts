export interface AttachmentReference {
  blob_id: string;
  filename: string;
  mime_type: string;
  size: number;
  key: string;
  nonce: string;
  type?: "file_reference";
  version?: 1 | 2;
  content_type?: string;
  size_bytes?: number;
  content_key?: string;
  aead_nonce?: string;
  sha256?: string;
  chunk_size?: number;
  width?: number;
  height?: number;
  /** A video's length in seconds, recorded by the sender's browser; see videoDuration. */
  duration?: number;
  thumbnail?: AttachmentReference;
}

export interface AttachmentsContent {
  text: string;
  attachments: AttachmentReference[];
}

export const ATTACHMENT_CONTENT_TYPE = "puffo/message+attachments/v1";
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
/**
 * Files up to this size are sealed and uploaded in one piece (version 1). The one-piece path builds the file as a
 * base64 string inside the page, which takes about 80 times the file's size in memory (155 MB for 2 MB), so it stays small.
 */
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
/** Larger files are streamed (version 2) up to this size. */
export const MAX_LARGE_ATTACHMENT_BYTES = 1024 * 1024 * 1024;
export const STREAM_CHUNK_BYTES = 1024 * 1024;
const MAX_STREAM_CHUNK_BYTES = 64 * 1024 * 1024;

export function isStreamedAttachment(meta: AttachmentReference): boolean {
  return meta.version === 2;
}

export function isAttachmentsContentType(contentType: string): boolean {
  return contentType === ATTACHMENT_CONTENT_TYPE;
}

/** The longest video length kept, in seconds (100 hours). A longer one is a broken file's or a stream's. */
export const MAX_VIDEO_SECONDS = 100 * 60 * 60;

/**
 * A video's length in seconds, kept to the millisecond, when it can be shown: not NaN, not Infinity (a live stream), not
 * 0, and not over MAX_VIDEO_SECONDS. Undefined otherwise, so no "0:00" is ever shown.
 */
export function videoDuration(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value > MAX_VIDEO_SECONDS) return undefined;
  const seconds = Math.round(value * 1000) / 1000;
  return seconds > 0 ? seconds : undefined;
}

/**
 * The length a sender writes into a video's reference: whole seconds, at least 1. The signed message JSON takes no
 * fractions (core's serialization refuses floats), so 4.5 would make the whole message fail to send.
 */
export const sentVideoDuration = (seconds: number): number => Math.max(1, Math.round(seconds));

const isSide = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0 && (n as number) <= 65_535;

export function parseAttachmentsContent(content: unknown): AttachmentsContent | null {
  if (!content || typeof content !== "object") return null;
  const candidate = content as Record<string, unknown>;
  if (typeof candidate.text !== "string" || !Array.isArray(candidate.attachments)) return null;
  const attachments: AttachmentReference[] = [];
  for (const value of candidate.attachments) {
    const attachment = parseReference(value);
    if (!attachment) return null;
    const thumbnail = parseReference((value as Record<string, unknown>).thumbnail);
    if (thumbnail?.mime_type.startsWith("image/")) attachment.thumbnail = thumbnail;
    attachments.push(attachment);
  }
  return { text: candidate.text, attachments };
}

function parseReference(value: unknown): AttachmentReference | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (
    typeof item.blob_id !== "string"
    || typeof item.filename !== "string"
    || typeof item.mime_type !== "string"
    || typeof item.size !== "number"
    || typeof item.key !== "string"
    || typeof item.nonce !== "string"
  ) return null;
  const attachment: AttachmentReference = {
    blob_id: item.blob_id,
    filename: item.filename,
    mime_type: item.mime_type,
    size: item.size,
    key: item.key,
    nonce: item.nonce,
  };
  if (item.type === "file_reference") attachment.type = "file_reference";
  if (item.version === 1) attachment.version = 1;
  if (item.version === 2) {
    if (!Number.isInteger(item.chunk_size) || (item.chunk_size as number) < 1 || (item.chunk_size as number) > MAX_STREAM_CHUNK_BYTES) return null;
    const size = item.size_bytes ?? item.size;
    if (!Number.isInteger(size) || (size as number) < 0 || (size as number) > MAX_LARGE_ATTACHMENT_BYTES) return null;
    attachment.version = 2;
    attachment.chunk_size = item.chunk_size as number;
  }
  if (typeof item.content_type === "string") attachment.content_type = item.content_type;
  if (typeof item.size_bytes === "number") attachment.size_bytes = item.size_bytes;
  if (typeof item.content_key === "string") attachment.content_key = item.content_key;
  if (typeof item.aead_nonce === "string") attachment.aead_nonce = item.aead_nonce;
  if (typeof item.sha256 === "string") attachment.sha256 = item.sha256;
  if (isSide(item.width) && isSide(item.height)) {
    attachment.width = item.width;
    attachment.height = item.height;
  }
  const duration = item.mime_type.startsWith("video/") ? videoDuration(item.duration) : undefined;
  if (duration) attachment.duration = duration;
  return attachment;
}

export type AttachmentLoadOptions = {
  namespace?: string;
  forceRefresh?: boolean;
};

export type DocumentKind = "markdown" | "text" | "html" | "pdf" | "docx";

export function attachmentFailureKey(namespace: string, blobId: string): string {
  return namespace ? `${namespace}|${blobId}` : blobId;
}
/**
 * Which limits a shared URL counts against: a full picture or video ("original"), or a small picture made for showing
 * small, such as a thumbnail or a drawn video frame ("small").
 */
export type BlobUrlPool = "original" | "small";

export interface AttachmentBlobScope {
  serverUrl: string;
  slug: string;
}
