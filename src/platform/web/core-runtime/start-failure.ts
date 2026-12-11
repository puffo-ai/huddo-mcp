import type { BootFailureReason } from "../../../shared/boot-failure-reasons";

type StartFailure = Readonly<{ type: "failed"; error: string; reason?: BootFailureReason }>;

/** A failed start-up, or a later failure with no `reason`; the start count sends the reason (#1494). */
export const failure = (error: unknown, reason?: BootFailureReason): StartFailure => ({
  type: "failed",
  error: error instanceof Error ? error.message : String(error),
  ...(reason ? { reason } : {}),
});

/** This browser has no session keys for the account, and core holds none either. */
export class NoLiveSessionError extends Error {}

/** The failure type of a failed start-up step; `noRuntime`: the step timed out and no tab runs the runtime. */
export function startUpReason(error: unknown, noRuntime: boolean): BootFailureReason {
  if (error instanceof NoLiveSessionError) return "no_session";
  if (noRuntime) return "core_timeout";
  const message = error instanceof Error ? error.message : String(error);
  return /^local_key_missing\b/.test(message) ? "keys_lost" : "session_start";
}
