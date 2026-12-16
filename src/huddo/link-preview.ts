import { parseAttachmentsContent, type AttachmentReference } from "../features/attachments/domain/attachment";
import { webAddress } from "./url-stop";

export type LinkPreview = Readonly<{ url: string; title?: string; description?: string; site?: string; image?: AttachmentReference }>;

const URL_RE = webAddress("<>\"'`", "i");
const BUILD_TIMEOUT_MS = 3000;
const SECRET_PARAM = /(^|[-_])(token|key|apikey|sig|signature|credential|code|secret|password|pwd|auth|otp|session|sid)$/i;
const IMAGE_MAX_EDGE = 640;

const text = (value: unknown, max: number) => {
  if (typeof value !== "string") return undefined;
  const clean = value.replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, max) : undefined;
};

export function firstLink(message: string): string | null {
  const found = URL_RE.exec(message)?.[0].replace(/[.,;:!?)\]]+$/, "");
  if (!found) return null;
  try {
    return new URL(found).href;
  } catch {
    return null;
  }
}

/** One-time or secret links (password resets, signed shares) are never fetched for a preview. */
export function looksSecret(url: string): boolean {
  const parsed = new URL(url);
  const keys = [...parsed.searchParams.keys(), ...new URLSearchParams(parsed.hash.slice(1)).keys()];
  return keys.some((key) => SECRET_PARAM.test(key));
}

export function sameLink(a: string, b: string): boolean {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return a === b;
  }
}

/** The preview the sender embedded in a message; everything in it is the sender's claim except the address. */
export function previewOf(content: unknown): LinkPreview | null {
  if (!content || typeof content !== "object") return null;
  const raw = (content as { preview?: unknown }).preview;
  if (!raw || typeof raw !== "object") return null;
  const fields = raw as Record<string, unknown>;
  const url = typeof fields.url === "string" && /^https?:\/\//i.test(fields.url) ? fields.url : null;
  if (!url) return null;
  const image = parseAttachmentsContent({ text: "", attachments: [fields.image] })?.attachments[0];
  return {
    url,
    title: text(fields.title, 200),
    description: text(fields.description, 400),
    site: text(fields.site, 80),
    ...(image && image.mime_type.startsWith("image/") ? { image } : {}),
  };
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const GITHUB_REF = /^\/([^/]+)\/([^/]+)\/(pull|issues)\/(\d+)(?:\/|$)/;

/** A GitHub pull request or issue, read from the address alone: "PR #31" and "acme/api". */
export function githubRef(url: string): { label: string; repo: string } | null {
  try {
    const u = new URL(url);
    const m = u.hostname === "github.com" ? GITHUB_REF.exec(u.pathname) : null;
    return m ? { label: `${m[3] === "pull" ? "PR" : "Issue"} #${m[4]}`, repo: `${m[1]}/${m[2]}` } : null;
  } catch {
    return null;
  }
}

async function unfurled(url: string): Promise<Record<string, unknown> | null> {
  // @story-line web.link-preview.unfurl
  const response = await fetch(`/huddo-api/unfurl?url=${encodeURIComponent(url)}`);
  return response.ok ? ((await response.json()) as Record<string, unknown>) : null;
}

export type FetchedPreview = Readonly<{ title?: string; description?: string; image?: string }>;

const fetchedPreviews = new Map<string, Promise<FetchedPreview | null>>();

async function fetchPreview(url: string): Promise<FetchedPreview | null> {
  if (looksSecret(url)) return null;
  const found = await unfurled(url);
  if (!found) return null;
  const image = typeof found.image === "string" ? `/huddo-api/unfurl-image?url=${encodeURIComponent(found.image)}` : undefined;
  return { title: text(found.title, 200), description: text(found.description, 400), image };
}

/** For links sent without a preview, such as an Agent's: asks Huddo's unfurl endpoint, never the linked site directly. */
export function fetchedPreview(url: string): Promise<FetchedPreview | null> {
  let pending = fetchedPreviews.get(url);
  if (!pending) {
    pending = fetchPreview(url).catch(() => {
      fetchedPreviews.delete(url);
      return null;
    });
    fetchedPreviews.set(url, pending);
  }
  return pending;
}

// @story web.link-preview.shrink
async function shrink(blob: Blob): Promise<File> {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, IMAGE_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
    if (!out) throw new Error("encode failed");
    return new File([out], "preview.jpg", { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}

async function previewImage(src: string, upload: (file: File) => Promise<AttachmentReference>): Promise<AttachmentReference | undefined> {
  try {
    // @story-line web.link-preview.picture
    const response = await fetch(`/huddo-api/unfurl-image?url=${encodeURIComponent(src)}`);
    // @story-line web.link-preview.picture-refused
    if (!response.ok) return undefined;
    // @story-line web.link-preview.upload-picture
    return await upload(await shrink(await response.blob()));
  } catch {
    // @story-line web.link-preview.no-picture
    return undefined;
  }
}

async function build(url: string, upload: (file: File) => Promise<AttachmentReference>): Promise<LinkPreview | null> {
  const found = await unfurled(url);
  // @story-line web.link-preview.unfurl-refused
  if (!found) return null;
  // @story-line web.link-preview.found
  const title = text(found.title, 200);
  const description = text(found.description, 400);
  const site = text(found.site, 80);
  const src = typeof found.image === "string" ? found.image : null;
  const image = src ? await previewImage(src, upload) : undefined;
  // @story-line web.link-preview.nothing
  if (!title && !description && !image) return null;
  // @story-line web.link-preview.ready
  return { url, ...(title ? { title } : {}), ...(description ? { description } : {}), ...(site ? { site } : {}), ...(image ? { image } : {}) };
}

/**
 * Fetches the first link's page once, as the sender, and returns a preview to send inside the message:
 * readers render it from the message and never contact the linked site.
 */
// @story web.link-preview.embed
export function embedPreview(message: string, upload: (file: File) => Promise<AttachmentReference>, timeoutMs = BUILD_TIMEOUT_MS): Promise<LinkPreview | null> {
  const url = firstLink(message);
  // @story-line web.link-preview.secret
  if (!url || looksSecret(url)) return Promise.resolve(null);
  // @story-line web.link-preview.no-answer
  return Promise.race([
    build(url, upload).catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ]);
}
