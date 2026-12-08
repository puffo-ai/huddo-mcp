import type { PuffoHttpClient } from "../../../http/client";
import type { CryptoOps } from "../../../http/types";
import { signedNow } from "../../../shared/server-clock";
import {
  generateEventNonce,
  generateEventUuid,
  signSpaceEvent,
  type SignedSpaceEvent,
  type SpaceEventSigner,
} from "../../../event/signed-space-event";
import { submitSpacesMembershipEvents } from "../../../application/runtime/spaces-membership-command-port";
import type { CreatedChannel, CreatedSpace } from "../domain";

export type SignedEvent = SignedSpaceEvent;
const generateNonce = generateEventNonce;

export function signEvent(
  crypto: CryptoOps,
  kind: string,
  payload: Record<string, unknown>,
  signerSlug: string,
  signerDeviceId: string,
  signerSubkeyId: string,
  signingKey: Uint8Array,
  http?: PuffoHttpClient,
): SignedEvent {
  return signSpaceEvent(
    crypto,
    {
      slug: signerSlug,
      deviceId: signerDeviceId,
      subkeyId: signerSubkeyId,
      subkeySecretKey: signingKey,
    },
    kind,
    payload,
    http,
  );
}

export type SignerSession = SpaceEventSigner;

export async function createSpace(
  http: PuffoHttpClient,
  crypto: CryptoOps,
  signer: SignerSession,
  name: string,
  betaCode?: string,
): Promise<CreatedSpace> {
  const spaceId = `sp_${generateEventUuid(crypto)}`;
  const joinedAt = await signedNow(http);
  const payload = {
    space_id: spaceId,
    name,
    created_at: joinedAt,
    nonce: generateEventNonce(crypto),
  };
  const event = signEvent(
    crypto,
    "create_space",
    payload,
    signer.slug,
    signer.deviceId,
    signer.subkeyId,
    signer.subkeySecretKey,
    http,
  );
  const resp = await submitSpacesMembershipEvents(http, spaceId, [event], betaCode ? { betaCode } : undefined);

  const generalEvent = resp.server_emitted_events?.find(
    (e) => e.kind === "create_channel",
  );
  const defaultChannel = generalEvent
    ? {
        channelId: generalEvent.payload.channel_id as string,
        name: generalEvent.payload.name as string,
        isPublic: generalEvent.payload.is_public === true,
      }
    : undefined;

  return { spaceId, name, joinedAt, defaultChannel };
}

export async function createChannel(
  http: PuffoHttpClient,
  crypto: CryptoOps,
  signer: SignerSession,
  spaceId: string,
  name: string,
  isEncrypted = false,
): Promise<CreatedChannel> {
  const channelId = `ch_${generateEventUuid(crypto)}`;
  const payload = {
    space_id: spaceId,
    channel_id: channelId,
    name,
    created_at: await signedNow(http),
    nonce: generateEventNonce(crypto),
  };
  const event = signEvent(
    crypto,
    "create_channel",
    payload,
    signer.slug,
    signer.deviceId,
    signer.subkeyId,
    signer.subkeySecretKey,
    http,
  );
  await submitSpacesMembershipEvents(http, spaceId, [event], { isEncrypted });
  return { channelId, spaceId, name, isEncrypted };
}

export async function removeFromSpace(
  http: PuffoHttpClient,
  crypto: CryptoOps,
  signer: SignerSession,
  spaceId: string,
  removedSlug: string,
): Promise<void> {
  const payload = {
    space_id: spaceId,
    removed_slug: removedSlug,
    effective_from: await signedNow(http),
    nonce: generateNonce(crypto),
  };
  const event = signEvent(
    crypto,
    "remove_from_space",
    payload,
    signer.slug,
    signer.deviceId,
    signer.subkeyId,
    signer.subkeySecretKey,
    http,
  );
  await submitSpacesMembershipEvents(http, spaceId, [event]);
}

export async function leaveSpace(
  http: PuffoHttpClient,
  crypto: CryptoOps,
  signer: SignerSession,
  spaceId: string,
  removeFirst: string[] = [],
  newOwnerSlug?: string,
): Promise<void> {
  const sign = (kind: "remove_from_space" | "transfer_space_ownership" | "leave_space", payload: Record<string, unknown>) =>
    signEvent(crypto, kind, payload, signer.slug, signer.deviceId, signer.subkeyId, signer.subkeySecretKey, http);
  const now = await signedNow(http);
  const events = [
    ...removeFirst.map((removedSlug) =>
      sign("remove_from_space", { space_id: spaceId, removed_slug: removedSlug, effective_from: now, nonce: generateNonce(crypto) }),
    ),
    ...(newOwnerSlug
      ? [sign("transfer_space_ownership", { space_id: spaceId, new_owner_slug: newOwnerSlug, issued_at: now, nonce: generateNonce(crypto) })]
      : []),
    sign("leave_space", { space_id: spaceId, effective_from: now, nonce: generateNonce(crypto) }),
  ];
  await submitSpacesMembershipEvents(http, spaceId, events);
}

export async function removeFromChannel(
  http: PuffoHttpClient,
  crypto: CryptoOps,
  signer: SignerSession,
  spaceId: string,
  channelId: string,
  removedSlug: string,
): Promise<void> {
  const payload = {
    space_id: spaceId,
    channel_id: channelId,
    removed_slug: removedSlug,
    effective_from: await signedNow(http),
    nonce: generateNonce(crypto),
  };
  const event = signEvent(
    crypto,
    "remove_from_channel",
    payload,
    signer.slug,
    signer.deviceId,
    signer.subkeyId,
    signer.subkeySecretKey,
    http,
  );
  await submitSpacesMembershipEvents(http, spaceId, [event]);
}

export async function leaveChannel(
  http: PuffoHttpClient,
  crypto: CryptoOps,
  signer: SignerSession,
  spaceId: string,
  channelId: string,
): Promise<void> {
  const payload = {
    space_id: spaceId,
    channel_id: channelId,
    effective_from: await signedNow(http),
    nonce: generateNonce(crypto),
  };
  const event = signEvent(
    crypto,
    "leave_channel",
    payload,
    signer.slug,
    signer.deviceId,
    signer.subkeyId,
    signer.subkeySecretKey,
    http,
  );
  await submitSpacesMembershipEvents(http, spaceId, [event]);
}

export async function updateMemberRole(
  http: PuffoHttpClient,
  crypto: CryptoOps,
  signer: SignerSession,
  spaceId: string,
  targetSlug: string,
  newRole: "admin" | "member",
): Promise<void> {
  const payload = {
    space_id: spaceId,
    target_slug: targetSlug,
    new_role: newRole,
    issued_at: await signedNow(http),
    nonce: generateNonce(crypto),
  };
  const event = signEvent(
    crypto,
    "update_role",
    payload,
    signer.slug,
    signer.deviceId,
    signer.subkeyId,
    signer.subkeySecretKey,
    http,
  );
  await submitSpacesMembershipEvents(http, spaceId, [event]);
}

export async function transferSpaceOwnership(
  http: PuffoHttpClient,
  crypto: CryptoOps,
  signer: SignerSession,
  spaceId: string,
  newOwnerSlug: string,
): Promise<void> {
  const payload = {
    space_id: spaceId,
    new_owner_slug: newOwnerSlug,
    issued_at: await signedNow(http),
    nonce: generateNonce(crypto),
  };
  const event = signEvent(
    crypto,
    "transfer_space_ownership",
    payload,
    signer.slug,
    signer.deviceId,
    signer.subkeyId,
    signer.subkeySecretKey,
    http,
  );
  await submitSpacesMembershipEvents(http, spaceId, [event]);
}
