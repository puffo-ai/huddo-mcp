import type { StoredMessage } from "./message";

export type PendingSendStatus = "sending" | "unconfirmed" | "failed";

export interface PendingSend {
  tempId: string;
  channelId: string | null;
  dmPeerSlug: string | null;
  message: StoredMessage;
  status: PendingSendStatus;
  startedAt: number;
  failureReason?: string;
  /** Core's envelope id for this send: its echo clears the row, and Retry posts core's stored envelope again. */
  envelopeId?: string;
}

export type ResendStrategy = "replay" | "fresh" | "blocked";

export function resendStrategy(pending: PendingSend): ResendStrategy {
  if (pending.envelopeId) return "replay";
  return typeof pending.message.content === "string" ? "fresh" : "blocked";
}

export function isResendable(pending: PendingSend): boolean {
  return resendStrategy(pending) !== "blocked";
}
