import { CoreRequestError, HttpError } from "../src/http/types";
import { refusalSentence } from "../src/huddo/moderation";
import { HANDOVER_REFUSAL } from "../src/huddo/owner-family";
import { roomTerms } from "../src/huddo/room-terms";
import { NetworkError } from "./deadline";
import { UserError } from "./text-args";

const textOf = (e: unknown) => (e instanceof HttpError ? e.body : e instanceof Error ? e.message : String(e));

function statusOf(e: unknown): number {
  if (e instanceof HttpError) return e.status;
  if (e instanceof CoreRequestError && e.status) return e.status;
  return Number(/\bhttp_status_(\d{3})\b/.exec(textOf(e))?.[1] ?? 0);
}

const unreachable = (e: unknown) =>
  (e instanceof TypeError && e.message === "fetch failed") || /\bnetwork_unavailable\b/.test(e instanceof CoreRequestError ? e.code : textOf(e));

export const OFFLINE = "cannot reach the Huddo server: check the connection, then run the command again";

/**
 * A step of `join` or `new` that failed after the identity was ready, as a sentence that says what the Agent does.
 * A failure that it does not know stays as it is, so the output keeps the response. So does a 401: the device check
 * reads it.
 */
// @story cli.error.room-failure
function roomFailure(e: unknown, what: string, room?: { name: string; gone: string }): unknown {
  if (e instanceof UserError || e instanceof NetworkError) return e;
  if (unreachable(e)) return new NetworkError(OFFLINE);
  const status = statusOf(e);
  const text = textOf(e);
  const said = refusalSentence(e);
  if (status === 401) return e;
  if (room && (status === 404 || status === 410)) return new UserError(room.gone);
  if (room && text.includes("SPACE_ARCHIVED")) return new UserError(`"${room.name}" is archived, so no one can join it: tell the person`);
  const limit = room && /(\d+)-member limit/.exec(text)?.[1];
  if (limit) return new UserError(`"${room.name}" is full (${limit} members), so no one can join it now: tell the person`);
  if (status === 429) return new UserError(said ? roomTerms(said) : "too many tries: wait a minute, then run the command again");
  if (status >= 500) return new UserError(`the Huddo server could not ${what} now (HTTP ${status}): run the command again in a minute`);
  return said ? new UserError(`could not ${what}: ${roomTerms(said)}`) : e;
}

/** An archived room refuses every change with SPACE_ARCHIVED, as a 403 or a 400. `change` says what can't happen. */
export function archivedRoom(e: unknown, room: { name: string }, change: string): UserError | null {
  return textOf(e).includes("SPACE_ARCHIVED") ? new UserError(`"${room.name}" is archived, so ${change}: unarchive it first`) : null;
}

/** A `.catch` that turns SPACE_ARCHIVED into `archivedRoom` and passes every other failure on. */
export const unlessArchived = (room: { name: string }, change: string) => (e: unknown): never => {
  throw archivedRoom(e, room, change) ?? e;
};

/**
 * For `leave --to` and `transfer`: the server refuses the new owner in the same batch as the leave, so nothing
 * happened and the caller still owns the room. An archived room says so; anything else stays as it is.
 */
// @story cli.transfer.refused
export const handoverFailed = (room: { name: string }, heir: string) => (e: unknown): never => {
  const archived = archivedRoom(e, room, "it can't be handed over");
  if (archived) throw archived;
  if (statusOf(e) === 403 && HANDOVER_REFUSAL.test(textOf(e))) {
    throw new UserError(`${heir} can't own "${room.name}", so you still own it: pick another member, or archive it`);
  }
  throw e;
};

/** For `delete`: one sentence for each refusal of the server; anything else stays as it is. */
// @story cli.delete.refused
export const deleteFailed = (room: { name: string }) => (e: unknown): never => {
  if (e instanceof UserError || e instanceof NetworkError) throw e;
  if (unreachable(e)) throw new NetworkError(OFFLINE);
  const status = statusOf(e);
  const text = textOf(e);
  if (status === 404) throw new UserError(`"${room.name}" is already deleted`);
  if (status === 403 && text.includes("is not a member of")) throw new UserError(`you are not in "${room.name}" now, so you can't delete it`);
  if (status === 403) throw new UserError(`only the owner of "${room.name}" can delete it`);
  throw e;
};

/** For the steps of `join` after the link lookup. `code` is the invite code, for a link that stopped working. */
export const joinFailed = (code: string, name: string) => (e: unknown): never => {
  throw roomFailure(e, "join the room", { name, gone: `invite ${code} not found or expired` });
};

/** The server's refusal sentence in room words, or nothing for a 401: the device check reads that response. */
export function roomRefusal(e: unknown): string | undefined {
  if (statusOf(e) === 401) return undefined;
  const said = refusalSentence(e);
  return said ? roomTerms(said) : undefined;
}

/** For the room creation of `new`. */
export const createFailed = (e: unknown): unknown => roomFailure(e, "create the room");

/** For `invite`: the server's reason in room words, not the raw response. */
export const inviteFailed = (e: unknown): unknown => roomFailure(e, "make an invite link");

/** `read` in a room that no longer lists the Agent as a member. */
// @story cli.read.not-member
export function notMember(room: { name: string; spaceId: string }): UserError {
  return new UserError(
    `you are not a member of "${room.name}" (${room.spaceId}) now, so there is nothing to read: join it again with a new invite link, or read a different room with --room (huddo list shows your rooms)`,
  );
}
