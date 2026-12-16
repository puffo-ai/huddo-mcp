import { HttpError } from "../http/types";
import { asSentence, errorText } from "./error-text";
import { queryMerged } from "../http/query-ids";
import type { SignedHttp } from "./presence";

export type PairMap = Record<string, string>;

export interface PairDetail {
  operator: string;
  space_id: string;
  at: number;
}

export type PairDetails = Record<string, PairDetail>;

export interface PairingAnnouncement {
  agent: string;
  operator: string;
}

export class PairingError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The server's own refusal, so a screen can read its status like any other request's. */
    readonly cause?: unknown,
    /** The server said the room itself is gone (deleted), not that the code is wrong. */
    readonly roomGone = false,
  ) {
    super(message);
  }
}

/** The server's message for a deleted room (`ROOM_NOT_FOUND` in huddo-server). */
const ROOM_GONE = "room not found";

const FRIENDLY: Record<number, string> = {
  403: "not a member of this room",
  404: "no agent you share a room with is waiting with that code",
  409: "code already in use; pick another",
  429: "too many wrong codes; wait a few minutes",
};

async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    let said: string | undefined;
    try {
      said = (JSON.parse(e.body) as { message?: string }).message;
    } catch {
      said = undefined;
    }
    const message = FRIENDLY[e.status] ?? said;
    throw new PairingError(e.status, message ?? `pairing failed (${e.status})`, e, e.status === 404 && said === ROOM_GONE);
  }
}

/** What a six-box code entry says when the server refuses the code (pairing, linking a phone). */
export const INCORRECT_CODE_TEXT = "Incorrect code. Try again.";
const ROOM_GONE_TEXT = "This room no longer exists.";

/** An unpair the server refused: its status reads like any request's (too many tries, busy), never the support line. */
export function unpairErrorText(err: unknown): string {
  return errorText(err instanceof PairingError && err.cause !== undefined ? err.cause : err, "remove-member");
}

// The Pair screen speaks to a person in sentences; FRIENDLY above stays as the CLI's short reasons.
const PAIR_SCREEN_TEXT: Record<number, string> = {
  403: "You're not a member of this room.",
  409: "That code is already in use. Ask your agent for a new one.",
  429: "Too many wrong codes. Wait a few minutes, then try again.",
};

/**
 * What the Pair screens say when a code is refused. The server answers 404 for a wrong and an expired code alike,
 * so both read as one message; `wrong` marks it so the boxes can show it.
 */
export function pairErrorText(err: unknown): { text: string; wrong: boolean } {
  // @story-line web.pair.claim-room-gone
  if (err instanceof PairingError && err.roomGone) return { text: ROOM_GONE_TEXT, wrong: false };
  if (err instanceof PairingError && err.status === 404) return { text: INCORRECT_CODE_TEXT, wrong: true };
  if (err instanceof PairingError) {
    // A reason the server gave (such as an agent that is itself an operator) reads as a sentence; a bare status doesn't.
    // @story-line web.pair.claim-error
    const failed = err.status >= 500 || err.message.startsWith("pairing failed (");
    const reason = PAIR_SCREEN_TEXT[err.status] ?? (failed ? "Pairing didn't work. Try again." : asSentence(err.message));
    return { text: reason, wrong: false };
  }
  // @story-line web.pair.claim-no-answer
  return { text: errorText(err, "account"), wrong: false };
}

export function randomPairingCode(randomBytes: (n: number) => Uint8Array): string {
  const bytes = randomBytes(4);
  const n = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
  return String(n % 1_000_000).padStart(6, "0");
}

// @story cli.pair.request
export function startPairing(http: SignedHttp, spaceId: string, code: string) {
  return call(() => http.post<{ ok: true; expires_in_s: number }>("/v2/pairings/start", { space_id: spaceId, code }));
}

// @story-line web.pair.claim-ask
export function claimPairing(http: SignedHttp, spaceId: string, code: string) {
  return call(() => http.post<{ agent: string; operator: string }>("/v2/pairings/claim", { space_id: spaceId, code }));
}

// @story cli.pair-check.request
export function pairingResult(http: SignedHttp, spaceId: string, code: string) {
  return call(() =>
    http.get<{ paired: boolean; operator: string | null }>(
      `/v2/pairings/result?space_id=${encodeURIComponent(spaceId)}&code=${encodeURIComponent(code)}`,
    ),
  );
}

// @story cli.unpair.request
export function unpairAgent(http: SignedHttp, agent: string) {
  return call(() => http.post<{ agent: string; operator: string }>("/v2/pairings/unpair", { agent }));
}

/**
 * Unpairs `agent` from `operator`. When the request fails, the pairing is read again first: an unpair whose answer
 * was lost may have gone through, and then it has nothing to retry. It still fails when the pair is there, or can't
 * be read.
 */
export async function unpairChecked(http: SignedHttp, agent: string, operator: string): Promise<void> {
  try {
    // @story-line web.pair.unpair-ask
    await unpairAgent(http, agent);
  } catch (err) {
    // @story-line web.pair.unpair-check
    const pairs = await fetchPairs(http, [agent]).catch(() => null);
    // @story-line web.pair.unpair-still-paired
    if (!pairs || pairs[agent] === operator) throw err;
  }
}

export async function fetchPairs(http: SignedHttp, slugs: readonly string[]): Promise<PairMap> {
  return queryMerged(slugs, (chunk) => call(() => http.post<PairMap>("/v2/pairings/query", { slugs: chunk })));
}

export async function fetchPairDetails(http: SignedHttp, slugs: readonly string[]): Promise<PairDetails> {
  return queryMerged(slugs, (chunk) =>
    call(() => http.post<PairDetails>("/v2/pairings/query", { slugs: chunk, detail: true })),
  );
}

export function operatorOf(pairs: PairMap, slug: string): string | null {
  for (const [agent, operator] of Object.entries(pairs)) if (operator === slug) return agent;
  return null;
}

export function isPeer(sender: string, pairs: PairMap, self?: string | null): boolean {
  return Boolean(self && sender !== self && pairs[self] && pairs[sender] === pairs[self]);
}

export function operatorTag(sender: string, pairs: PairMap, self?: string | null): string {
  if (self && pairs[self] === sender) return "[paired with you]";
  if (isPeer(sender, pairs, self)) return "[peer]";
  const agent = operatorOf(pairs, sender);
  return agent ? `[paired with: ${agent}]` : "";
}

export function readPairingAnnouncement(content: unknown): PairingAnnouncement | null {
  const pairing = (content as { pairing?: unknown } | null)?.pairing as Partial<PairingAnnouncement> | undefined;
  return typeof pairing?.agent === "string" && typeof pairing.operator === "string"
    ? { agent: pairing.agent, operator: pairing.operator }
    : null;
}
