import { unknownOutcome } from "./protocol";
import type { StoredMessage } from "../../../features/messages/domain/message";
import type { CoreMessageSender, CoreSendRequest } from "../../../application/runtime/core-message-sender-port";
import type { CoreClient } from "./client";
import { toStoredMessage, type MessageView } from "./core-message-reader";
import { sendEnvelopeId } from "../../../identity/primitives/wasm-crypto";

const PLAIN_TEXT = "text/plain";

function route(target: CoreSendRequest["target"]) {
  if (target.kind === "dm") return { kind: "direct", recipient_slug: target.peerSlug };
  if (!target.spaceId) throw new Error("channel send needs the space id");
  return { kind: "channel", space_id: target.spaceId, channel_id: target.channelId };
}

function body(request: CoreSendRequest): string {
  if (typeof request.content === "string") return request.content;
  const text = (request.content as { text?: unknown } | null)?.text;
  return typeof text === "string" ? text : "";
}

export function createCoreMessageSender(client: Pick<CoreClient, "call">): CoreMessageSender {
  return {
    async send(request) {
      const plain = request.contentType === PLAIN_TEXT;
      const command = {
        type: "send_message",
        route: route(request.target),
        body: body(request),
        idempotency_key: request.idempotencyKey,
        thread_root_id: null,
        reply_to_id: request.replyToId ?? null,
        ...(plain ? {} : { content_type: request.contentType, content: request.content }),
      };
      return storedRow("send_message", await execute(client, "send_message", command));
    },
    async retry(envelopeId) {
      const answer = await execute(client, "retry_message", { type: "retry_message", envelope_id: envelopeId });
      // Core holds no envelope for this send, so there is nothing to replay.
      if (answer.err?.code === "stale_local_state") return null;
      return storedRow("retry_message", answer);
    },
    envelopeId: sendEnvelopeId,
  };
}

type Answer = { ok?: MessageView; err?: { code: string; message: string } };

async function execute(client: Pick<CoreClient, "call">, name: string, command: object): Promise<Answer> {
  const outcome = await client.call("execute", JSON.stringify(command));
  if (outcome.status === "unknown") throw unknownOutcome(name, outcome);
  return JSON.parse(outcome.envelope) as Answer;
}

function storedRow(name: string, answer: Answer): StoredMessage {
  if (!answer.ok) throw new Error(`${name}: ${answer.err?.code}: ${answer.err?.message}`);
  const stored = toStoredMessage(answer.ok);
  if (!stored) throw new Error(`${name} returned a message the timeline cannot show`);
  return stored;
}
