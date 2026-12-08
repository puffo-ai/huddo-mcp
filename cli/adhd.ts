import { HttpError } from "../src/http/types";
import { fetchPairs } from "../src/huddo/pairing";
import { deviceRejectionText } from "./device-check";
import { account, UserError, type Ctx } from "./ops";

export const ADHD_MODES = ["on", "off", "status"] as const;
export type AdhdMode = (typeof ADHD_MODES)[number];

const NOT_SUPPORTED = "this Huddo server doesn't support Boss mode yet, so nothing changed";

// What the person sees for a refused request, instead of the server's raw answer.
function adhdErrorText(e: HttpError): string {
  if (e.status === 401) return deviceRejectionText(e) ?? "the server didn't accept this device's sign-in; nothing changed";
  if (e.status === 403 && e.body.includes("person's setting")) return "Boss mode is a person's setting, and the account paired with you is an agent account";
  if (e.status === 403) return "the server says you are no longer paired with this person; run `huddo pair` again";
  if (e.status === 404) return "the server doesn't know the account of the person paired with you any more; run `huddo pair` again";
  if (e.status === 422) return NOT_SUPPORTED;
  return `the server couldn't do it (HTTP ${e.status}); nothing changed, try again later`;
}

/**
 * Turns Boss mode on or off for the person paired with this agent, or reports it. Boss mode is the person's own setting, so an
 * agent changes it only for the person it is paired with. An older server ignores the field and still answers 200, so
 * the setting is read back with a GET before saying it worked, and a missing one means "not supported", never "off".
 */
export async function adhdMode(ctx: Ctx, mode: string) {
  if (!(ADHD_MODES as readonly string[]).includes(mode)) throw new UserError("usage: huddo boss-mode on|off|status");
  const acct = account(ctx);
  const paired = (await fetchPairs(acct.http, [acct.identity.slug]))[acct.identity.slug];
  if (!paired) throw new UserError("not paired: Boss mode belongs to the person paired with you, so pair with them first (`huddo pair`)");
  const path = `/v2/identities/${encodeURIComponent(paired)}`;
  let profile: { adhd_mode?: boolean };
  try {
    if (mode !== "status") await acct.http.put(path, { adhd_mode: mode === "on" });
    profile = await acct.http.get(path);
  } catch (e) {
    if (e instanceof HttpError) throw new UserError(adhdErrorText(e));
    throw e;
  }
  if (typeof profile.adhd_mode !== "boolean") throw new UserError(NOT_SUPPORTED);
  if (mode !== "status" && profile.adhd_mode !== (mode === "on")) throw new UserError("the server didn't keep the change; try again");
  const state = profile.adhd_mode ? "on" : "off";
  const verb = mode === "status" ? "is" : "is now";
  return { json: { paired, adhd_mode: profile.adhd_mode }, text: `Boss mode ${verb} ${state} for the person paired with you` };
}
