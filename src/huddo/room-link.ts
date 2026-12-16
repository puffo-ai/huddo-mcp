// No imports, so Pages Functions can use it too.

/** huddo-server's public lookup from a room id to the room's newest live invite code. */
export const roomLinkPath = (spaceId: string) => `/v2/invitations/rooms/${encodeURIComponent(spaceId)}`;

const UUID_HEX = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}";

/** A room id as the server makes it: `sp_` and a version 4 UUID, with or without its hyphens (core's rule). */
const ROOM_ID = new RegExp(`^sp_(?:${UUID_HEX})$`, "i");

/** What a bare `sp_...` id or a `/chat/<room>` or `/join/<room>` link names as a room, before the id is checked. */
function roomTarget(target: string): string | null {
  const trimmed = target.trim();
  if (/^sp_[\w-]+$/.test(trimmed)) return trimmed;
  const path = /^https?:\/\/[^/?#]+(\/[^?#]*)/i.exec(trimmed)?.[1];
  return path ? (/^\/(?:chat|join)\/(sp_[\w-]+)\/?$/.exec(path)?.[1] ?? null) : null;
}

/** The room id in a bare `sp_...` id or a `/chat/<room>` or `/join/<room>` link; null for anything else, an invite
 *  or a malformed room id included. */
export function roomIdFromJoinTarget(target: string): string | null {
  const id = roomTarget(target);
  return id && ROOM_ID.test(id) ? id : null;
}

/** The id when a bare id or a room link names a room by an id that is not `sp_` and a UUID, such as
 *  `sp_sp_<uuid>`; null otherwise. */
export function malformedRoomId(target: string): string | null {
  const id = roomTarget(target);
  return id && !ROOM_ID.test(id) ? id : null;
}

export const malformedRoomIdText = (id: string) => `"${id}" is not a room id: a room id is sp_ and a UUID, such as sp_0b6f6c2e-4a1d-4c8e-9f3a-2d5e7b9c1a40`;

export function roomLinkCode(body: unknown): string | null {
  const code = (body as { code?: unknown } | null)?.code;
  return typeof code === "string" && code ? code : null;
}
