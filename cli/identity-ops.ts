import { readFileSync, writeFileSync } from "node:fs";
import { EARLIER_KEYS_WORK } from "../src/huddo/agent-guide";
import { displayNameError } from "../src/huddo/names";
import { HttpError } from "../src/http/types";
import { registerNewDevice } from "../src/identity/device/register-device";
import { BackupImportError, decryptKeyBackup, exportKeyBackup } from "../src/identity/primitives/backup";
import { fetchProfiles } from "../src/ui/services/profile-service";
import { listIdentitySlugs, loadState, updateConfig } from "./home";
import { BackupKeyError, backupStatus, createBackup, keepKeyHintFor, openBackup, removeBackup } from "./identity-backup";
import {
  account,
  avatarBytes,
  cachedNames,
  createIdentity,
  nameAndSlug,
  profileTarget,
  rememberNames,
  saveProfile,
  setAvatar,
  type Ctx,
} from "./ops";
import { accountFor, activeSlug } from "./runtime";
import { UserError } from "./text-args";

// @story cli.whoami.run
export async function whoami(ctx: Ctx) {
  const acct = account(ctx);
  // @story-line cli.whoami.profile
  const [profile] = await fetchProfiles(acct.http, [acct.identity.slug]).catch(() => []);
  // @story-line cli.whoami.done
  if (profile?.display_name) rememberNames({ [profile.slug]: profile.display_name });
  return {
    json: {
      slug: acct.identity.slug,
      device_id: acct.identity.device_id,
      server_url: acct.identity.server_url,
      display_name: profile?.display_name ?? null,
      avatar_url: profile?.avatar_url ?? null,
    },
    text: [
      // @story-line cli.whoami.result
      `you:     ${nameAndSlug(profile?.display_name, acct.identity.slug)}`,
      `slug:    ${acct.identity.slug}`,
      `name:    ${profile?.display_name ?? "-"}`,
      `avatar:  ${profile?.avatar_url ?? "-"}`,
      `device:  ${acct.identity.device_id}`,
      `server:  ${acct.identity.server_url}`,
    ].join("\n"),
  };
}

// @story cli.identity.list
export async function identityList() {
  const active = activeSlug();
  const names = cachedNames();
  const items = listIdentitySlugs().map((slug) => ({
    slug,
    name: names[slug] ?? null,
    active: slug === active,
  }));
  return {
    json: items,
    // @story-line cli.identity.list-result
    text: items.map((i) => `${i.active ? "*" : " "} ${nameAndSlug(i.name, i.slug)}`).join("\n") || "(no identities)",
  };
}

export async function identityNew(ctx: Ctx, name?: string) {
  // @story-line cli.identity.created
  const { acct, backup } = await createIdentity(ctx.rt, name);
  // @story-line cli.identity.new-result
  return { json: { slug: acct.identity.slug, active: true, ...backup.json }, text: `created ${acct.identity.slug} (now active)${backup.text}` };
}

export async function backupCommand(ctx: Ctx, sub: string | undefined, key: string | undefined) {
  const withKey = (run: (k: string) => Promise<{ json: unknown; text: string }>) => {
    // @story-line cli.backup.no-key
    if (!key) throw new UserError(`usage: huddo backup ${sub} --key <code>`);
    return run(key);
  };
  switch (sub) {
    case "create": return backupCreate(ctx);
    case "status": return backupStatusCmd(ctx);
    case "remove": return withKey((k) => backupRemove(ctx, k));
    case "recover": return withKey((k) => backupRecover(ctx, k));
    // @story-line cli.backup.unknown
    default: throw new UserError(`unknown backup command "${sub ?? ""}" (see huddo --help)`);
  }
}

// @story cli.backup-create.run
export async function backupCreate(ctx: Ctx) {
  const acct = account(ctx);
  const key = await createBackup(acct).catch((e: unknown) => {
    if (e instanceof HttpError && e.status === 409) {
      // @story-line cli.backup-create.full
      throw new UserError("this identity already has 5 backups; remove one with `huddo backup remove --key <code>` first");
    }
    throw e;
  });
  return {
    // @story-line cli.backup-create.done
    json: { slug: acct.identity.slug, backup_key: key, backup_hint: keepKeyHintFor(key) },
    // @story-line cli.backup-create.result
    text: `recovery code for ${acct.identity.slug}: ${key}\n${keepKeyHintFor(key)}\n${EARLIER_KEYS_WORK}`,
  };
}

// @story cli.backup-status.run
export async function backupStatusCmd(ctx: Ctx) {
  const acct = account(ctx);
  // @story-line cli.backup-status.listed
  const made = (await backupStatus(acct)).map((b) => new Date(b.created_at_ms).toISOString());
  return {
    // @story-line cli.backup-status.result
    json: { slug: acct.identity.slug, backups: made.map((created_at) => ({ created_at })) },
    text: made.length
      ? `${acct.identity.slug} has ${made.length} backup${made.length === 1 ? "" : "s"}, made ${made.join(", ")}`
      // @story-line cli.backup-status.none
      : `no backup for ${acct.identity.slug}; run \`huddo backup create\``,
  };
}

function keyError(e: unknown): never {
  if (e instanceof BackupKeyError || e instanceof BackupImportError) throw new UserError(e.message);
  throw e;
}

// @story cli.backup-remove.run
export async function backupRemove(ctx: Ctx, key: string) {
  // @story-line cli.backup-remove.done
  const slug = await removeBackup(ctx.rt.http(), key).catch(keyError);
  // @story-line cli.backup-remove.result
  return { json: { slug, removed: true }, text: `removed a backup of ${slug}; its recovery code no longer works` };
}

// @story cli.backup-recover.run
export async function backupRecover(ctx: Ctx, key: string) {
  // @story-line cli.backup-recover.opened
  const stored = await openBackup(ctx.rt.http(), key).catch(keyError);
  const identity = await registerNewDevice(stored, ctx.rt.crypto);
  // @story-line cli.backup-recover.saved
  await ctx.rt.keyStore.saveIdentity(identity);
  updateConfig((c) => {
    c.active = identity.slug;
  });
  await accountFor(ctx.rt, identity.slug).http.ensureAccountSubkey();
  // @story-line cli.backup-recover.result
  return { json: { slug: identity.slug, active: true }, text: `recovered ${identity.slug} on this device (now active); the recovery code still works` };
}

// @story cli.identity.use
export async function identityUse(slug: string) {
  // @story-line cli.identity.use-missing
  if (!listIdentitySlugs().includes(slug)) throw new UserError(`no identity ${slug} in this HUDDO_HOME (see identity list)`);
  updateConfig((c) => {
    c.active = slug;
  });
  // @story-line cli.identity.use-result
  return { json: { slug, active: true }, text: `active identity: ${slug}` };
}

// @story cli.update-name.run
export async function updateName(ctx: Ctx, name: string, forOperator?: boolean) {
  const trimmed = name.trim();
  const error = displayNameError(trimmed);
  // @story-line cli.update-name.invalid
  if (error) throw new UserError(error);
  const acct = account(ctx);
  const target = await profileTarget(acct, forOperator);
  await saveProfile(acct, target.slug, { display_name: trimmed });
  // @story-line cli.update-name.saved
  rememberNames({ [target.slug]: trimmed });
  // @story-line cli.update-name.result
  return { json: { slug: target.slug, display_name: trimmed }, text: `${target.whose}display name set to "${trimmed}"` };
}

// @story cli.update-avatar.run
export async function updateAvatar(ctx: Ctx, arg: string, forOperator?: boolean) {
  return setAvatar(ctx, await avatarBytes(arg), forOperator);
}

// @story cli.export.run
export async function exportIdentity(ctx: Ctx, opts: { passphrase?: string; out?: string }) {
  const acct = account(ctx);
  const generated = opts.passphrase === undefined;
  const passphrase = opts.passphrase ?? Buffer.from(ctx.rt.crypto.generateRandomBytes(12)).toString("base64url");
  // @story-line cli.export.seal
  const bundle = await (await exportKeyBackup(acct.identity, passphrase)).text();
  const shown = generated ? { passphrase } : {};
  const line = generated ? `\npassphrase: ${passphrase}` : "";
  if (opts.out) {
    // @story-line cli.export.written
    writeFileSync(opts.out, bundle, { mode: 0o600 });
    return {
      json: { slug: acct.identity.slug, file: opts.out, ...shown },
      // @story-line cli.export.result
      text: `bundle for ${acct.identity.slug} written to ${opts.out}${line}`,
    };
  }
  // @story-line cli.export.printed
  return { json: { slug: acct.identity.slug, bundle, ...shown }, text: `${bundle}${line}` };
}

// @story cli.import.run
export async function importIdentity(ctx: Ctx, file: string, passphrase: string) {
  const text = file === "-" ? readFileSync(0, "utf8") : readFileSync(file, "utf8");
  const identity = await registerNewDevice(await decryptKeyBackup(new Blob([text]), passphrase), ctx.rt.crypto);
  // @story-line cli.import.saved
  await ctx.rt.keyStore.saveIdentity(identity);
  updateConfig((c) => {
    c.active = identity.slug;
  });
  await accountFor(ctx.rt, identity.slug).http.ensureAccountSubkey();
  // @story-line cli.import.result
  return { json: { slug: identity.slug, active: true }, text: `imported ${identity.slug} (now active)` };
}
