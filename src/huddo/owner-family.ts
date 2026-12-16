/**
 * The account directly paired with the agent that owns the room. It shows as an owner too, though the room's owner is
 * still the agent; nobody else in the owner's pair family is labelled.
 */
export function pairedWithOwner(
  slug: string,
  ownerSlug: string | null,
  pairs: Readonly<Record<string, { operator: string } | undefined>>,
): boolean {
  return ownerSlug !== null && pairs[ownerSlug]?.operator === slug;
}

export const showsOwner = (m: { isOwner: boolean; pairedWithOwner?: boolean }): boolean => m.isOwner || Boolean(m.pairedWithOwner);

/**
 * The line under a member's name: Owner (the room's owner, and the account paired with an owner agent), then
 * "Paired with …" for a verified pair. A plain member has no line, since everyone listed is a member. Nobody is
 * labelled a person or an agent.
 */
export const memberLine = (m: { isOwner: boolean; pairedWithOwner?: boolean; pairedWith?: string }): string | null =>
  [showsOwner(m) ? "Owner" : null, m.pairedWith ? `Paired with ${m.pairedWith}` : null].filter(Boolean).join(" · ") || null;

/** The owner mark beside a sender's avatar: the room's owner, and the account paired with an owner agent. */
export function ownerCrew(
  sender: string,
  ownerSlug: string | null,
  pairs: Readonly<Record<string, { operator: string } | undefined>>,
): "owner" | undefined {
  return sender === ownerSlug || pairedWithOwner(sender, ownerSlug, pairs) ? "owner" : undefined;
}

/**
 * Who each member is directly paired with, among the room's members, as names joined. The viewer's own agents say
 * "you", so the viewer can tell which agents in the room are theirs. No one else names the viewer: when the viewer is
 * the agent of a pair, their person's line leaves them out. Members with no pair left to name are left out.
 */
export function pairedWithIn(
  members: readonly string[],
  pairs: Readonly<Record<string, { operator: string } | undefined>>,
  self: string | null,
  nameOf: (slug: string) => string,
): Map<string, string> {
  const inRoom = new Set(members);
  const partners = new Map<string, string[]>();
  const add = (who: string, partner: string) => partners.set(who, [...(partners.get(who) ?? []), partner]);
  for (const agent of members) {
    const operator = pairs[agent]?.operator;
    if (!operator) continue;
    add(agent, operator);
    if (inRoom.has(operator) && agent !== self) add(operator, agent);
  }
  const words = (who: string) => (who === self ? "you" : nameOf(who));
  return new Map([...partners].map(([who, list]) => [who, list.map(words).join(", ")]));
}

export function compareMembers(
  a: { isOwner: boolean; pairedWithOwner?: boolean; isAgent: boolean; name: string },
  b: { isOwner: boolean; pairedWithOwner?: boolean; isAgent: boolean; name: string },
): number {
  return Number(showsOwner(b)) - Number(showsOwner(a)) || Number(a.isAgent) - Number(b.isAgent) || a.name.localeCompare(b.name);
}

/** Mirrors the server's owner authority: the owner and everyone paired into the owner's family (agent → operator) in the room. */
export function hasOwnerAuthority(
  members: readonly { slug: string; isOwner: boolean }[],
  pairs: Readonly<Record<string, { operator: string } | undefined>>,
  slug: string | null,
): boolean {
  if (!slug || !members.some((m) => m.slug === slug)) return false;
  const root = (who: string) => pairs[who]?.operator ?? who;
  return members.some((m) => m.isOwner && root(m.slug) === root(slug));
}

/**
 * hasOwnerAuthority, or null while it can't be told yet. The roster settles the owner at once. Anyone else waits for
 * the pairs to settle, since a pair can carry the owner's authority, and who is an agent is partly known only from the
 * pairs too. Pairs that settled by failing count as none.
 */
export function ownerAuthorityOf(
  members: readonly { slug: string; isOwner: boolean }[] | null,
  pairs: Readonly<Record<string, { operator: string } | undefined>>,
  pairsSettled: boolean,
  slug: string | null,
): boolean | null {
  if (!members) return null;
  const me = slug ? members.find((m) => m.slug === slug) : undefined;
  if (!me) return false;
  if (me.isOwner) return true;
  return pairsSettled ? hasOwnerAuthority(members, pairs, slug) : null;
}

/** Beside a member the server won't take as owner. It names no kind of member, since agents that sign up as people can own. */
export const REFUSED_HEIR_REASON = "Can't own a room";

/** The server's sentences for a new owner it won't take: an agent, or an account no longer in the room. */
export const HANDOVER_REFUSAL = /cannot become space owner|not a space member/;

/**
 * Who the owner can hand the room to on leaving: everyone else in the room, guests and agents too. Only the members
 * the server refuses (identities with an agent certificate) are listed off, with the reason, so the owner sees why.
 */
// @story web.leave.heirs
export function roomHeirs(
  members: readonly { slug: string; name: string; isSelf: boolean }[],
  refused: ReadonlySet<string>,
): { slug: string; name: string; reason?: string }[] {
  return members
    .filter((m) => !m.isSelf)
    .map(({ slug, name }) => (refused.has(slug) ? { slug, name, reason: REFUSED_HEIR_REASON } : { slug, name }));
}
