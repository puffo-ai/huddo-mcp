import type { SignedHttp } from "./presence";
import { cachedRequest, forgetCachedRequest, storeCachedRequest } from "./request-cache";

export const SLOW_MODE_STEPS = [1, 10, 60, 300] as const;
export const MAX_CHARS_STEPS = [200, 500, 1500, 3000] as const;
export const BLOCKED_TEXT = "A blocked message";

export interface HuddoLimits {
  slow_mode_s: number;
  max_message_chars: number;
  link_join: boolean;
}

export const DEFAULT_LIMITS: HuddoLimits = { slow_mode_s: 1, max_message_chars: 3000, link_join: true };

const enc = encodeURIComponent;

// @story web.chat.limits
export function fetchLimits(http: SignedHttp, spaceId: string): Promise<HuddoLimits> {
  return cachedRequest(`limits:${spaceId}`, () => loadLimits(http, spaceId));
}

async function loadLimits(http: SignedHttp, spaceId: string): Promise<HuddoLimits> {
  // @story-line web.chat.limits-get
  const space = await http.get<Partial<HuddoLimits>>(`/spaces/${enc(spaceId)}`);
  return {
    slow_mode_s: space.slow_mode_s ?? DEFAULT_LIMITS.slow_mode_s,
    max_message_chars: space.max_message_chars ?? DEFAULT_LIMITS.max_message_chars,
    link_join: space.link_join ?? DEFAULT_LIMITS.link_join,
  };
}

export async function setLimits(http: SignedHttp, spaceId: string, patch: Partial<HuddoLimits>): Promise<HuddoLimits> {
  const next = await http.put<Partial<HuddoLimits>>(`/v2/spaces/${enc(spaceId)}/limits`, { ...patch }).catch((err: unknown) => {
    forgetCachedRequest(`limits:${spaceId}`);
    throw err;
  });
  const limits = {
    slow_mode_s: next.slow_mode_s ?? DEFAULT_LIMITS.slow_mode_s,
    max_message_chars: next.max_message_chars ?? DEFAULT_LIMITS.max_message_chars,
    link_join: next.link_join ?? patch.link_join ?? DEFAULT_LIMITS.link_join,
  };
  storeCachedRequest(`limits:${spaceId}`, limits);
  return limits;
}

// @story web.chat.blocks
export function fetchBlocks(http: SignedHttp): Promise<string[]> {
  // @story-line web.chat.blocks-get
  return cachedRequest("blocks", async () => (await http.get<{ blocked: string[] }>("/v2/blocks")).blocked);
}

export async function setBlocked(http: SignedHttp, slug: string, blocked: boolean): Promise<string[]> {
  const path = `/v2/blocks/${enc(slug)}`;
  const resp = blocked ? await http.put<{ blocked: string[] }>(path) : await http.delete<{ blocked: string[] }>(path);
  storeCachedRequest("blocks", resp.blocked);
  return resp.blocked;
}

export const charCount = (text: string) => [...text].length;

export function formatSeconds(s: number): string {
  return s < 60 ? `${s}s` : `${s / 60} min`;
}

export type SendLimitError =
  | { kind: "slow_mode"; retryAfterMs: number; message: string }
  | { kind: "too_long"; message: string };

/** A direct request gives the body as JSON. Core gives it inside its error text with the quotes escaped, and cuts it at 160 characters. */
function refusalBody(err: unknown): { error?: string; message?: string; retry_after_ms?: number; cut?: boolean } | null {
  const raw = (err as { body?: unknown })?.body;
  const text = typeof raw === "string" ? raw : err instanceof Error ? err.message : String(err);
  for (const candidate of [text, text.replace(/\\"/g, '"')]) {
    const json = /\{[\s\S]*\}/.exec(candidate)?.[0];
    if (json) {
      try {
        return JSON.parse(json) as { error?: string; message?: string; retry_after_ms?: number };
      } catch {}
    }
    const error = /"error"\s*:\s*"([A-Z_]+)"/.exec(candidate)?.[1];
    if (error) {
      const wait = /"retry_after_ms"\s*:\s*(\d+)/.exec(candidate)?.[1];
      const message = /"message"\s*:\s*"([^"]*)/.exec(candidate)?.[1];
      return { error, message, retry_after_ms: wait ? Number(wait) : undefined, cut: true };
    }
  }
  return null;
}

/** What the server said when it refused a request: the `message` of its body, or null when the error has none. */
// @story cli.send.refusal
export function refusalSentence(err: unknown): string | null {
  return refusalBody(err)?.message?.trim() || null;
}

export function sendLimitError(err: unknown): SendLimitError | null {
  const body = refusalBody(err);
  if (!body) return null;
  // A body that core cut can lose the wait. With no wait, slow mode is a plain 429 for the caller.
  if (body.error === "SLOW_MODE" && body.cut && body.retry_after_ms === undefined) return null;
  if (body.error === "SLOW_MODE") {
    const retryAfterMs = body.retry_after_ms ?? 1000;
    return { kind: "slow_mode", retryAfterMs, message: `Slow mode is on: you can send again in ${Math.max(1, Math.ceil(retryAfterMs / 1000))}s.` };
  }
  if (body.error === "MESSAGE_TOO_LONG") {
    return { kind: "too_long", message: body.message ?? "Message is too long for this room." };
  }
  return null;
}
