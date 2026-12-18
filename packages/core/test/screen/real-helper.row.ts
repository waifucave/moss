// A CI-only row (.github/workflows/spike-screen.yml, the macOS "engine host" job): the engine's ScreenHost against the
// REAL `moss-screen` built from native/screen/macos on the runner, over an in-memory link with a fake viewer that
// acknowledges what it gets. It prints `[screen] <runner> <row>=<value>` lines and exits non-zero when a row fails.
// It is not a test file (no `.test.ts`): the suites never run it, and it captures a real screen.
//
//   bun packages/core/test/screen/real-helper.row.ts <path to moss-screen>
import { ScreenHost } from "../../src/screen";
import { SCREEN_RECORDING_OFF } from "../../src/screen/permissions";
import { spawnProcess } from "../../src/screen/process";
import { encodeScreenAck } from "../../src/screen/ack";
import { FakeTransport } from "./fakes";

const runner = process.env.SCREEN_RUNNER ?? "local";
const row = (name: string, value: string | number | boolean): void => console.log(`[screen] ${runner} ${name}=${value}`);
const binary = process.argv[2];
if (binary === undefined) {
  console.error("usage: real-helper.row.ts <path to moss-screen>");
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

const VIEWER = "v".repeat(32);
const transport = new FakeTransport();
const host = new ScreenHost({
  // The plain helper as a child of this process (the runner's own responsibility): the stand-in start. The app's own start, through
  // the trampoline, is `app-helper.row.ts`.
  helper: { spawn: (io) => spawnProcess([binary], io) },
  transport,
  tuning: { idleMs: 1000 },
  log: (line) => console.log(`[screen] ${runner} log ${line}`),
});

try {
  // What the helper says is allowed (read only: nothing here ever asks). A runner whose helper may capture runs the rows below;
  // one whose helper may not is refused in words, and the capture rows are left out: both are right, so neither fails the job.
  const grants = await host.permissions();
  row("engine_permissions_available", grants.available);
  row("engine_screen_recording", grants.screenRecording);
  row("engine_accessibility", grants.accessibility);
  check("engine_permissions_answered", grants.available);
  const listed = await host.displays();
  row("engine_displays", listed.displays.length);
  if (listed.reason !== undefined) row("engine_displays_reason", listed.reason);
  if (!grants.screenRecording) {
    check("engine_displays_refused_in_words", listed.displays.length === 0 && listed.reason === SCREEN_RECORDING_OFF);
    const refused = await host.watch({ device: VIEWER, display: 1 }).then(() => undefined, (e: unknown) => (e instanceof Error ? e.message : String(e)));
    check("engine_watch_refused_in_words", refused === SCREEN_RECORDING_OFF);
    check("engine_no_session_after_refusal", host.sessions().length === 0);
    row("engine_capture_rows", "left out: this helper may not capture here");
    host.close();
    await sleep(300);
    row("engine_result", failed ? "fail" : "pass");
    process.exit(failed ? 1 : 0);
  }
  check("engine_has_display", listed.displays.length > 0);
  const display = listed.displays.find((d) => d.main) ?? listed.displays[0];
  if (display === undefined) throw new Error("no display to watch");
  row("engine_display_points", `${display.width}x${display.height}@${display.scale}`);

  const watched = await host.watch({ device: VIEWER, display: display.id, window: 4 });
  check("engine_watch_answered", watched.stream.length > 0);
  const viewer = transport.streams[0]!;
  check("engine_stream_meta", JSON.stringify(viewer.meta) === JSON.stringify({ v: 1, stream: watched.stream, display: display.id, acks: true, window: 4 }));

  // The viewer acknowledges every frame it gets, as a decoder that keeps up does.
  let acked = 0;
  const ackNew = (): void => {
    for (const c of viewer.chunks().slice(acked)) {
      acked++;
      if (c.kind === "frame") viewer.push(encodeScreenAck(c.timestamp));
    }
  };
  const seen = (): { config: number; key: number; frames: number } => {
    const chunks = viewer.chunks();
    return { config: chunks.filter((c) => c.kind === "config").length, key: chunks.filter((c) => c.kind === "frame" && c.key).length, frames: chunks.filter((c) => c.kind === "frame").length };
  };
  const timer = setInterval(ackNew, 20);
  const gotKey = await until(() => seen().key >= 1, 15_000);
  const first = seen();
  row("engine_config_frames", first.config);
  row("engine_keyframes_first", first.key);
  check("engine_config_then_keyframe", gotKey && first.config >= 1 && viewer.kinds()[0] === "config");

  // A keyframe on request: the viewer says it dropped a frame, and the helper encodes the picture again even on a still screen.
  const before = seen().key;
  viewer.push(encodeScreenAck(0, { needKeyframe: true }));
  const again = await until(() => seen().key > before, 10_000);
  check("engine_keyframe_on_request", again);
  row("engine_frames_total", seen().frames);

  // The screen is moving (the runner draws): more than the keyframes arrive, or at least the stream stays up.
  await sleep(1500);
  clearInterval(timer);
  row("engine_frames_after", seen().frames);
  check("engine_session_alive", host.sessions().length === 1 && !viewer.ended);

  host.stop({ device: VIEWER, stream: watched.stream });
  await sleep(200);
  check("engine_stop_ended_frame", viewer.lastEnded()?.reason === "stopped" && viewer.ended);
  check("engine_no_session_left", host.sessions().length === 0);

  // A relayed viewer: no video, JPEG stills at half the picture, the answer and the stream's meta saying so.
  const RELAYED = "r".repeat(32);
  transport.paths.set(RELAYED, "relay");
  const relayed = await host.watch({ device: RELAYED, display: display.id });
  check("engine_relay_answer_stills", relayed.relayed === true && relayed.mode === "stills");
  const rv = transport.streams[1]!;
  check("engine_relay_meta_stills", (rv.meta as { relayed?: boolean; mode?: string }).relayed === true && (rv.meta as { mode?: string }).mode === "stills");
  let racked = 0;
  const rtimer = setInterval(() => {
    for (const c of rv.chunks().slice(racked)) {
      racked++;
      if (c.kind === "frame") rv.push(encodeScreenAck(c.timestamp));
    }
  }, 20);
  const rPicture = await until(() => rv.chunks().some((c) => c.kind === "frame"), 15_000);
  const rConfig = rv.chunks().find((c) => c.kind === "config");
  check("engine_relay_jpeg_config_then_picture", rPicture && rConfig?.kind === "config" && rConfig.codec === "jpeg" && rv.kinds()[0] === "config");
  const firstPicture = rv.chunks().find((c) => c.kind === "frame");
  if (firstPicture?.kind === "frame") {
    const d = firstPicture.data;
    check("engine_relay_picture_is_a_jpeg", d[0] === 0xff && d[1] === 0xd8 && d[d.length - 2] === 0xff && d[d.length - 1] === 0xd9 && firstPicture.key);
    row("engine_relay_picture_bytes", d.length);
  }
  if (rConfig?.kind === "config") {
    const full = Math.round(display.width * display.scale);
    row("engine_relay_config_size", `${rConfig.width}x${rConfig.height} of ${full}x${Math.round(display.height * display.scale)}`);
    check("engine_relay_half_picture", Math.abs(rConfig.width - full / 2) <= 2);
  }
  await sleep(4000);
  clearInterval(rtimer);
  const rFrames = rv.chunks().filter((c) => c.kind === "frame").length;
  row("engine_relay_pictures_in_4s_plus", rFrames);
  check("engine_relay_no_h264", rv.chunks().every((c) => c.kind !== "config" || c.codec === "jpeg"));
  check("engine_relay_stays_up", host.sessions().length === 1 && !rv.ended);
  host.stop({ device: RELAYED, stream: relayed.stream });
  await sleep(200);
} catch (e) {
  row("engine_error", e instanceof Error ? e.message : String(e));
  failed = true;
} finally {
  host.close();
  await sleep(500);
}
row("engine_result", failed ? "fail" : "pass");
process.exit(failed ? 1 : 0);
