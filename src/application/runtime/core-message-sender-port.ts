import type { StoredMessage } from "../../features/messages/domain/message";
import type { ConversationTarget } from "../../features/messages/domain/outgoing-message";

export type CoreSendRequest = Readonly<{
  target: ConversationTarget;
  contentType: string;
  content: unknown;
  idempotencyKey: string;
  replyToId?: string;
}>;

export type CoreMessageSender = Readonly<{
  send(request: CoreSendRequest): Promise<StoredMessage>;
  /** Posts the envelope core stored for this send again, so the server keeps one copy; null when core stored none. */
  retry(envelopeId: string): Promise<StoredMessage | null>;
  /** The envelope id core gives a send with this key, known before the send's answer comes back. */
  envelopeId(senderSlug: string, idempotencyKey: string): string;
}>;

let installed: CoreMessageSender | null = null;
const waiters = new Set<(sender: CoreMessageSender) => void>();

// @story web.core.sender-ready
export function installCoreMessageSender(sender: CoreMessageSender | null): void {
  installed = sender;
  if (sender) for (const waiter of [...waiters]) waiter(sender);
}

export function coreMessageSender(): CoreMessageSender | null {
  return installed;
}

export const SENDER_WAIT_MS = 60_000;

export function awaitCoreMessageSender(timeoutMs = SENDER_WAIT_MS): Promise<CoreMessageSender> {
  if (installed) return Promise.resolve(installed);
  return new Promise((resolve, reject) => {
    const ready = (sender: CoreMessageSender) => {
      waiters.delete(ready);
      clearTimeout(timer);
      resolve(sender);
    };
    const timer = setTimeout(() => {
      waiters.delete(ready);
      reject(new Error("The core runtime is not ready yet"));
    }, timeoutMs);
    waiters.add(ready);
  });
}
