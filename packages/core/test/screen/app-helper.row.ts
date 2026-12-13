// A CI-only row (.github/workflows/spike-screen.yml, the macOS "app" job): the helper as the engine starts it, the executable of MOSS Screen's
// app, through the spawn trampoline (`SPAWN_TRAMPOLINE_SOURCE`, written to a temporary `spawn.mjs`) on the Bun running this script. It prints
// `[screen] <runner> <row>=<value>` lines and exits non-zero when a row fails. It is not a test file: the suites never run it.
//
//   bun packages/core/test/screen/app-helper.row.ts "<path to MOSS Screen Dev.app>/Contents/MacOS/moss-screen"
//
// What it shows on a runner: the app's helper starts through the trampoline and says `ready`; it reports `responsible` (printed, not judged:
// whether macOS judges a disclaimed child as the app is the Beta runner's row); `permissions` answers two booleans and never prompts (a runner
// has no person to click); `ask` is never sent. With Screen Recording off (what a disclaimed child of a runner has), the engine's host refuses
// the display list and a watch in words, and starts no capture. With it on, those rows are left out: both are right.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScreenHost } from "../../src/screen";
import { HelperClient } from "../../src/screen/helper";
import { SCREEN_RECORDING_OFF } from "../../src/screen/permissions";
import { spawnHelperProcess } from "../../src/screen/process";
import { SPAWN_TRAMPOLINE_SOURCE } from "../../src/registry/plugin-fence";
import { FakeTransport } from "./fakes";

const runner = process.env.SCREEN_RUNNER ?? "local";
const row = (name: string, value: string | number | boolean): void => console.log(`[screen] ${runner} ${name}=${value}`);
const binary = process.argv[2];
if (binary === undefined) {
  console.error("usage: app-helper.row.ts <path to the app's moss-screen>");
  process.exit(2);
}

let failed = false;
const check = (name: string, ok: boolean): void => {
  row(name, ok);
  if (!ok) failed = true;
};

const dir = mkdtempSync(join(tmpdir(), "moss-screen-app-row-"));
const trampoline = join(dir, "spawn.mjs");
writeFileSync(trampoline, SPAWN_TRAMPOLINE_SOURCE);
const launch = { bun: process.execPath, trampoline };
const spawn = (io: Parameters<typeof spawnHelperProcess>[1]) => spawnHelperProcess(binary, io, launch);

try {
  // The helper alone: ready, `responsible`, the two grants.
  const client = new HelperClient(spawn, { video: () => {}, event: () => {}, closed: () => {} });
  await client.ready();
  check("app_started_through_trampoline", true);
  check("app_ready_reports_responsible", client.isResponsible !== undefined);
  row("app_responsible", client.isResponsible === true);
  const grants = await client.permissions();
  check("app_permissions_two_booleans", typeof grants.screenRecording === "boolean" && typeof grants.accessibility === "boolean");
  row("app_screenRecording", grants.screenRecording);
  row("app_accessibility", grants.accessibility);
  row("app_permissions_false_false", !grants.screenRecording && !grants.accessibility);
  client.shutdown();

  // The engine's host over the app's helper: Screen Recording off is refused in words, and nothing is captured.
  const transport = new FakeTransport();
  const host = new ScreenHost({ helper: { spawn }, transport, tuning: { idleMs: 500 } });
  try {
    const status = await host.permissions();
    check("app_host_permissions_available", status.available);
    if (!status.screenRecording) {
      const listed = await host.displays();
      check("app_displays_refused_in_words", listed.displays.length === 0 && listed.reason === SCREEN_RECORDING_OFF);
      const refused = await host.watch({ device: "v".repeat(32), display: 1 }).then(() => undefined, (e: unknown) => (e instanceof Error ? e.message : String(e)));
      check("app_watch_refused_in_words", refused === SCREEN_RECORDING_OFF);
      check("app_no_stream_opened", transport.streams.length === 0 && host.sessions().length === 0);
    } else {
      row("app_capture_rows", "left out: the runner allowed Screen Recording to this helper");
    }
  } finally {
    host.close();
  }
} catch (e) {
  row("app_error", e instanceof Error ? e.message : String(e));
  failed = true;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
row("app_result", failed ? "fail" : "pass");
process.exit(failed ? 1 : 0);
