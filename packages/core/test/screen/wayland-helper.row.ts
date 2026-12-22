// A CI-only row (.github/workflows/spike-screen.yml, the job "screen helper wayland"): the engine's ScreenHost against the REAL Linux
// `moss-screen` on a Wayland session whose portal is the stand-in (native/screen/linux/src/bin/standin-portal.rs, on a private session
// bus) and whose PipeWire is a private daemon with a test producer. It proves the engine's side of the restore token: kept in the home
// (mode 0600) after the first watch, sent back on the next one, never logged. Every row says "against a stand-in portal".
// It is not a test file (no `.test.ts`): the suites never run it.
//
//   bun packages/core/test/screen/wayland-helper.row.ts <path to moss-screen> <the stand-in's call log>
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScreenHost } from "../../src/screen";
import { encodeScreenAck } from "../../src/screen/ack";
import { spawnHelperDirect } from "../../src/screen/process";
import { fileRestoreTokenStore, restoreTokenPath } from "../../src/screen/restore-token";
import { FakeTransport } from "./fakes";

const runner = process.env.SCREEN_RUNNER ?? "local";
const STANDIN = "(against a stand-in portal)";
const row = (name: string, value: string | number | boolean): void => console.log(`[screen] ${runner} ${name}=${value} ${STANDIN}`);
const [binary, callLog] = [process.argv[2], process.argv[3]];
if (binary === undefined || callLog === undefined) {
  console.error("usage: wayland-helper.row.ts <path to moss-screen> <the stand-in's call log>");
  process.exit(2);
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (what: () => boolean, ms: number): Promise<boolean> => {
  const t0 = Date.now();
  while (!what()) {
    if (Date.now() - t0 > ms) return false;
    await sleep(25);
  }
  return true;
};
let failed = false;
const check = (name: string, ok: boolean): void => {
  row(name, ok);
  if (!ok) failed = true;
};
const calls = (): string[] => {
  try {
    return readFileSync(callLog, "utf8").split("\n").filter((l) => l.startsWith("call "));
  } catch {
    return [];
  }
};

// The session the helper is given: the runner's private one (the job set these), and nothing of this process beyond them.
const env: Record<string, string> = {};
for (const k of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "WAYLAND_DISPLAY", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP"]) {
  const v = process.env[k];
  if (v !== undefined && v !== "") env[k] = v;
}
const home = mkdtempSync(join(tmpdir(), "moss-wayland-row-"));
const tokenFile = restoreTokenPath(home);
const logged: string[] = [];
const transport = new FakeTransport();
const host = new ScreenHost({
  helper: {
    os: "linux",
    restoreToken: fileRestoreTokenStore(() => tokenFile),
    desktop: async () => ({ type: "wayland", env }),
    spawn: (io) => spawnHelperDirect(binary, io, "linux", env),
  },
  platform: "linux",
  transport,
  tuning: { idleMs: 30_000 },
  log: (line) => {
    logged.push(line);
    console.log(`[screen] ${runner} log ${line}`);
  },
});

/** One watch: config and a picture arrive (acknowledged as they come), then it is stopped. */
async function watchOnce(device: string, n: number): Promise<boolean> {
  const watched = await host.watch({ device, display: 0, window: 4 });
  const viewer = transport.streams[n]!;
  let acked = 0;
  const timer = setInterval(() => {
    for (const c of viewer.chunks().slice(acked)) {
      acked++;
      if (c.kind === "frame") viewer.push(encodeScreenAck(c.timestamp));
    }
  }, 20);
  const pictured = await until(() => viewer.chunks().some((c) => c.kind === "frame"), 20_000);
  clearInterval(timer);
  host.stop({ device, stream: watched.stream });
  await until(() => host.sessions().length === 0, 5_000);
  return pictured && viewer.kinds()[0] === "config";
}

try {
  const before = await host.permissions();
  row("engine_wayland_permissions_before", `${before.available}/${before.screenRecording}/${before.accessibility}/${before.session ?? "-"}`);
  check("engine_wayland_nothing_kept_yet_so_not_allowed", before.available && !before.screenRecording && !before.accessibility && before.session === "wayland");

  check("engine_wayland_first_watch_pictures", await watchOnce("a".repeat(32), 0));
  const kept = await until(() => {
    try {
      return readFileSync(tokenFile, "utf8").length > 0;
    } catch {
      return false;
    }
  }, 5_000);
  const token = kept ? readFileSync(tokenFile, "utf8") : "";
  const mode = kept ? statSync(tokenFile).mode & 0o777 : 0;
  row("engine_wayland_token_file_mode", mode.toString(8));
  check("engine_wayland_token_kept_in_the_home_0600", kept && mode === 0o600 && token === "standin-token-1");

  check("engine_wayland_second_watch_pictures", await watchOnce("b".repeat(32), 1));
  const selects = calls().filter((l) => l.startsWith("call RemoteDesktop.SelectDevices"));
  row("engine_wayland_select_devices_calls", selects.length);
  check("engine_wayland_first_watch_sent_no_token", selects[0]?.includes("restore_token=-") === true && selects[0]?.includes("persist_mode=2") === true);
  check("engine_wayland_token_passed_back_on_the_next_watch", selects[1]?.includes("restore_token=standin-token-1") === true);
  const next = await until(() => {
    try {
      return readFileSync(tokenFile, "utf8") === "standin-token-2";
    } catch {
      return false;
    }
  }, 5_000);
  check("engine_wayland_new_token_replaces_the_old", next);

  const after = await host.permissions();
  check("engine_wayland_allowed_once_kept", after.available && after.screenRecording && after.accessibility);
  check("engine_wayland_token_never_logged", !logged.some((l) => l.includes("standin-token")));
} catch (e) {
  row("engine_wayland_error", e instanceof Error ? e.message : String(e));
  failed = true;
} finally {
  host.close();
  await sleep(500);
  rmSync(home, { recursive: true, force: true });
}
row("engine_wayland_result", failed ? "fail" : "pass");
process.exit(failed ? 1 : 0);
