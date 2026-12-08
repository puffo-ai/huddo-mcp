import type { PuffoHttpClient } from "../../../http/client";
import { HttpError, type CryptoOps } from "../../../http/types";
import { signedNow } from "../../../shared/server-clock";
import {
  generateEventNonce,
  generateEventUuid,
  signSpaceEvent,
} from "../../../event/signed-space-event";
import type { InviteSigner } from "../domain/signer";
import {
  CREATE_INVITE_CAPABILITY_KIND,
  REDEEM_INVITE_CAPABILITY_KIND,
  REVOKE_INVITE_CAPABILITY_KIND,
  type CapabilityMutationResponse,
  type CreateInviteCapabilityPayload,
  type InvitationLinkList,
  type InvitationLinkListItem,
  type InvitationLinkPreview,
  type InvitationShowcaseMessages,
  type InviteCapabilityScope,
  type RedeemInviteCapabilityPayload,
  type RevokeInviteCapabilityPayload,
} from "../domain/capability";
import { generateInviteCapabilityKey } from "./capability-crypto";

const LINKS_PATH = "/v2/invitations/links";
export type InviteLinkOwnerGuard = () => void;

async function signInviteEvent(
  crypto: CryptoOps,
  signer: InviteSigner,
  kind: string,
  payload: Record<string, unknown>,
  http: PuffoHttpClient,
) {
  return "sign" in signer ? signer.sign(kind, payload) : signSpaceEvent(crypto, signer, kind, payload, http);
}

function linkPath(shortCode: string, suffix = ""): string {
  return `${LINKS_PATH}/${encodeURIComponent(shortCode)}${suffix}`;
}

export interface CreateInviteLinkParams {
  spaceId: string;
  scope: InviteCapabilityScope;
  maxUses: number | null;
  expiresAt: number;
}

export interface CreatedInviteLink {
  linkId: string;
  inviteId: string;
  shortCode: string;
  eventId: string;
}

export async function createInviteLink(
  http: PuffoHttpClient,
  crypto: CryptoOps,
  signer: InviteSigner,
  params: CreateInviteLinkParams,
  assertActive?: InviteLinkOwnerGuard,
): Promise<CreatedInviteLink> {
  const material = await generateInviteCapabilityKey(crypto);
  const inviteId = `inv_${generateEventUuid(crypto)}`;
  const payload: CreateInviteCapabilityPayload = {
    invite_id: inviteId,
    space_id: params.spaceId,
    scope: params.scope,
    max_uses: params.maxUses,
    expires_at: params.expiresAt,
    invite_public_key: material.publicKeyBase64url,
    created_at: await signedNow(http),
    nonce: generateEventNonce(crypto),
  };
  const event = await signInviteEvent(
    crypto,
    signer,
    CREATE_INVITE_CAPABILITY_KIND,
    payload as unknown as Record<string, unknown>,
    http,
  );
  assertActive?.();
  const response = await http.post<CapabilityMutationResponse>(LINKS_PATH, {
    event,
  });
  assertActive?.();
  if (!response.short_code) {
    throw new Error("invite link create response is missing short_code");
  }
  return {
    linkId: response.link_id,
    inviteId,
    shortCode: response.short_code,
    eventId: event.event_id,
  };
}

export async function lookupInviteLink(
  http: PuffoHttpClient,
  shortCode: string,
): Promise<InvitationLinkPreview> {
  return http.getUnsigned<InvitationLinkPreview>(linkPath(shortCode));
}

/**
 * Whether a failed lookup means the link itself is no good: the server answered 4xx (unknown, expired or revoked).
 * Anything else said nothing about the link, so it may work on a retry: offline, a 5xx, and the two 4xx answers about
 * the request rather than the link, 408 (timed out) and 429 (too many requests).
 */
export function isDeadInviteLink(err: unknown): boolean {
  return err instanceof HttpError && isDeadLinkStatus(err.status);
}

export function isDeadLinkStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

export async function loadInviteShowcaseMessages(
  http: PuffoHttpClient,
  shortCode: string,
  channelId: string,
): Promise<InvitationShowcaseMessages> {
  return http.getUnsigned<InvitationShowcaseMessages>(
    `${linkPath(shortCode)}/channels/${encodeURIComponent(channelId)}/messages`,
  );
}

export interface RedeemInviteLinkParams {
  shortCode: string;
  inviteId: string;
  spaceId: string;
}

export async function redeemInviteLink(
  http: PuffoHttpClient,
  crypto: CryptoOps,
  signer: InviteSigner,
  params: RedeemInviteLinkParams,
  assertActive?: InviteLinkOwnerGuard,
): Promise<CapabilityMutationResponse> {
  const payload: RedeemInviteCapabilityPayload = {
    redemption_id: `red_${generateEventUuid(crypto)}`,
    invite_id: params.inviteId,
    space_id: params.spaceId,
    redeemer_slug: signer.slug,
    redeemer_device_id: signer.deviceId,
    redeemer_subkey_id: signer.subkeyId,
    redeemed_at: await signedNow(http),
    nonce: generateEventNonce(crypto),
  };
  const event = await signInviteEvent(
    crypto,
    signer,
    REDEEM_INVITE_CAPABILITY_KIND,
    payload as unknown as Record<string, unknown>,
    http,
  );
  assertActive?.();
  const response = await http.post<CapabilityMutationResponse>(
    linkPath(params.shortCode, "/redeem"),
    { event },
  );
  assertActive?.();
  return response;
}

// @story cli.invite.revoke-request
export async function revokeInviteLink(
  http: PuffoHttpClient,
  crypto: CryptoOps,
  signer: InviteSigner,
  params: { shortCode: string; inviteId: string; spaceId: string },
  assertActive?: InviteLinkOwnerGuard,
): Promise<CapabilityMutationResponse> {
  const payload: RevokeInviteCapabilityPayload = {
    invite_id: params.inviteId,
    space_id: params.spaceId,
    revoked_at: await signedNow(http),
    nonce: generateEventNonce(crypto),
  };
  const event = await signInviteEvent(
    crypto,
    signer,
    REVOKE_INVITE_CAPABILITY_KIND,
    payload as unknown as Record<string, unknown>,
    http,
  );
  assertActive?.();
  const response = await http.post<CapabilityMutationResponse>(
    linkPath(params.shortCode, "/revoke"),
    { event },
  );
  assertActive?.();
  return response;
}

// @story cli.invite.links
export async function listInviteLinks(
  http: PuffoHttpClient,
  spaceId: string,
  assertActive?: InviteLinkOwnerGuard,
): Promise<InvitationLinkListItem[]> {
  const links: InvitationLinkListItem[] = [];
  let cursor: string | undefined;
  do {
    const params = new URLSearchParams({ space_id: spaceId });
    if (cursor) params.set("after", cursor);
    assertActive?.();
    const result = await http.get<InvitationLinkList>(
      `${LINKS_PATH}?${params.toString()}`,
    );
    assertActive?.();
    links.push(...result.links);
    cursor = result.next_cursor;
  } while (cursor);
  return links;
}

export function buildInviteLinkUrl(origin: string, shortCode: string): string {
  return `${origin}/i/${encodeURIComponent(shortCode)}`;
}
