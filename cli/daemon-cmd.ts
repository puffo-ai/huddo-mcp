import { runDaemon } from "./daemon";
import { daemonEnabled, daemonLogPath, hello, request } from "./ipc";
import { UserError } from "./text-args";

// @story cli.status.daemon
export async function daemonSummary(): Promise<{ running: boolean; detail: string }> {
  // @story-line cli.status.daemon-off
  if (!daemonEnabled()) return { running: false, detail: "off (HUDDO_DAEMON=0): every command talks to the server directly" };
  const up = await hello(800);
  // @story-line cli.status.daemon-down
  if (!up) return { running: false, detail: "not running: commands talk to the server directly" };
  const st = await request("status", {}, { timeoutMs: 2_000 }).catch(() => null);
  const realtime = st ? (st.wsConnected ? "websocket connected" : st.realtime === "polling" ? "polling" : "websocket not connected") : "status unknown";
  // @story-line cli.status.daemon-up
  return { running: true, detail: `running (${realtime})` };
}

export async function daemonCommand(sub: string | undefined): Promise<{ json: unknown; text: string } | undefined> {
  switch (sub) {
    case "run":
      // @story-line cli.daemon-run.run
      await runDaemon({ foreground: true });
      return;
    // @story-line cli.daemon-status.run
    case "status": {
      // @story-line cli.daemon-status.hello
      const up = await hello(1_500);
      if (!up) {
        // @story-line cli.daemon-status.down
        return { json: { running: false, log: daemonLogPath() }, text: `daemon: not running (log: ${daemonLogPath()})` };
      }
      // @story-line cli.daemon-status.read
      const st = await request("status", {}, { timeoutMs: 3_000 });
      const rooms = (st.rooms as { name: string; spaceId: string }[] | undefined) ?? [];
      return {
        json: { running: true, ...st, ok: undefined },
        text: [
          // @story-line cli.daemon-status.result
          `daemon:     running (pid ${String(st.pid)}, since ${String(st.startedAt)})`,
          `version:    ${String(st.version ?? "-")}`,
          `identity:   ${String(st.slug ?? "-")}`,
          `realtime:   ${st.realtime === "polling" ? "core syncs every 15s (this Node has no WebSocket)" : st.wsConnected ? "websocket connected" : "websocket not connected"}${st.lastError ? ` (last error: ${String(st.lastError)})` : ""}`,
          `ipc:        ${String(st.transport ?? "-")}`,
          `rooms:      ${rooms.length}${rooms.length ? ` (${rooms.map((r) => r.name).join(", ")})` : ""}`,
          `last event: ${String(st.lastEventAt ?? "-")}`,
          `log:        ${String(st.log)}`,
        ].join("\n"),
      };
    }
    // @story-line cli.daemon-stop.run
    case "stop": {
      // @story-line cli.daemon-stop.hello
      const up = await hello(1_500);
      if (!up) {
        // @story-line cli.daemon-stop.down
        return { json: { running: false }, text: "daemon: not running" };
      }
      // @story-line cli.daemon-stop.done
      await request("stop", {}, { timeoutMs: 3_000 });
      // @story-line cli.daemon-stop.result
      return { json: { stopped: true, pid: up.pid }, text: `daemon stopped (pid ${up.pid})` };
    }
    default:
      // @story-line cli.daemon.usage
      throw new UserError("usage: huddo daemon status|stop|run");
  }
}
