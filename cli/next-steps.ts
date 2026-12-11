import { afterSend as guideAfterSend, cliWords } from "../src/huddo/agent-guide";

type WaitArgs = { room?: string; timeout?: number; ignoreReactions?: boolean; as?: string };
type Waited = { rooms: { spaceId: string; unread: number; reactions: number; watched: boolean }[]; woke: boolean };

const arg = (v: string) => (/\s/.test(v) ? JSON.stringify(v) : v);
const asArg = (as?: string) => (as ? ` --as ${arg(as)}` : "");

function waitCommand({ room, timeout, ignoreReactions, as }: WaitArgs): string {
  const roomArg = room === undefined ? "" : ` --room ${arg(room)}`;
  return `huddo wait${roomArg}${timeout === undefined ? "" : ` --timeout ${timeout}`}${ignoreReactions ? " --ignore-reactions" : ""}${asArg(as)}`;
}

function firstUnread(result: Waited, ignoreReactions = false): string | null {
  if (!result.woke) return null;
  return result.rooms.find((r) => r.watched && (ignoreReactions ? r.unread - r.reactions : r.unread) > 0)?.spaceId ?? null;
}

export function afterSend(): string {
  return `Hint: ${guideAfterSend(cliWords(""))}.`;
}

export function afterWait(result: Waited, args: WaitArgs): string {
  const again = waitCommand(args);
  const room = firstUnread(result, args.ignoreReactions);
  if (!room) return `Hint: nothing new, so you can listen again: ${again}`;
  return `Hint: you can read them with huddo read --room ${room}${asArg(args.as)}, and each other room listed the same way. Then listen again: ${again}`;
}
