// Trial of two ways to show an Android emulator's screen and send it input (run.sh calls this with a mode).
// Only Bun built-ins and what is on the runner (adb, the emulator, its proto files). Rows are printed, nothing is written to disk but scratch files.
//   env   : versions, proto fields, load, boot
//   adb   : screencap stills, screenrecord h264 stream, input tap/text
//   grpc  : the emulator's own gRPC (getScreenshot, streamScreenshot, sendTouch, sendKey), token probes; arg2 = h2 | raw
//   end   : load after, the emulator's own help for the token flags
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import http2 from "node:http2";
import net from "node:net";

const MODE = process.argv[2] ?? "";
const TRANSPORT = process.argv[3] ?? "h2";
const WORK = process.env.WORK ?? "/tmp";
const PORT = 8554;
const SVC = "android.emulation.control.EmulatorController";
const STREAM_MS = 10_000;

const now = () => performance.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = (s: unknown) => String(s).replace(/"/g, "'").replace(/\s+/g, " ").slice(0, 300);
function row(path: string, step: string, kv: Record<string, unknown> = {}) {
  console.log(`ROW path=${path} step=${step} ` + Object.entries(kv).map(([k, v]) => `${k}=${typeof v === "string" && /\s/.test(v) ? `"${q(v)}"` : v}`).join(" "));
}
function fail(path: string, step: string, reason: unknown, kv: Record<string, unknown> = {}) {
  console.log(`ROW path=${path} step=${step} ` + Object.entries(kv).map(([k, v]) => `${k}=${v}`).join(" ") + ` FAIL reason="${q(reason instanceof Error ? reason.message : reason)}"`);
}
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex").slice(0, 16);
const load = () => readFileSync("/proc/loadavg", "utf8").split(" ").slice(0, 3).join("/");

function run(cmd: string, args: string[], timeoutMs = 20_000) {
  const t = now();
  const r = spawnSync(cmd, args, { maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs });
  return { out: (r.stdout ?? Buffer.alloc(0)) as Buffer, err: String(r.stderr ?? ""), code: r.status, ms: now() - t };
}
const EMU = `${process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? "/usr/local/lib/android/sdk"}/emulator/emulator`;
const adb = (...a: string[]) => run("adb", a);
const sh = (cmd: string) => adb("shell", cmd);
const pngDims = (b: Buffer) => (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 ? `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}` : "n/a");

// ------------------------------------------------------------------ protobuf, by hand
function varint(n: number): number[] {
  const out: number[] = [];
  let v = BigInt(n < 0 ? BigInt.asUintN(64, BigInt(n)) : n);
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return out;
}
const tag = (f: number, w: number) => varint((f << 3) | w);
const fInt = (f: number, v: number) => (v === 0 ? [] : [...tag(f, 0), ...varint(v)]);
const fLen = (f: number, b: number[] | Uint8Array) => [...tag(f, 2), ...varint(b.length), ...b];
const fStr = (f: number, s: string) => fLen(f, [...Buffer.from(s, "utf8")]);
type Field = { num: number; wire: number; int?: number; bytes?: Buffer };
function decode(buf: Buffer): Field[] {
  const out: Field[] = [];
  let i = 0;
  const rv = () => { let r = 0n, s = 0n; for (;;) { const b = buf[i++]; if (b === undefined) throw new Error("eof"); r |= BigInt(b & 0x7f) << s; if (!(b & 0x80)) break; s += 7n; } return r; };
  while (i < buf.length) {
    const t = Number(rv()); const num = t >> 3, wire = t & 7;
    if (wire === 0) out.push({ num, wire, int: Number(rv()) });
    else if (wire === 2) { const l = Number(rv()); out.push({ num, wire, bytes: buf.subarray(i, i + l) }); i += l; }
    else if (wire === 1) { out.push({ num, wire, bytes: buf.subarray(i, i + 8) }); i += 8; }
    else if (wire === 5) { out.push({ num, wire, bytes: buf.subarray(i, i + 4) }); i += 4; }
    else throw new Error("wire " + wire);
  }
  return out;
}

// Field numbers come from the emulator's own proto on the runner; the defaults are only a fallback.
const fieldNo: Record<string, number> = {};
const imgFormats: [string, number][] = [];
function loadProto(): string {
  const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, "/usr/local/lib/android/sdk"].filter(Boolean) as string[];
  let file = "";
  for (const r of roots) {
    const f = run("find", [r + "/emulator", "-name", "emulator_controller.proto"]).out.toString().trim().split("\n")[0];
    if (f) { file = f; break; }
  }
  if (!file) return "";
  const text = readFileSync(file, "utf8");
  const pkg = /^package\s+([\w.]+);/m.exec(text)?.[1] ?? "?";
  const msgs = ["ImageFormat", "Image", "Touch", "TouchEvent", "KeyboardEvent"];
  for (const m of msgs) {
    const start = text.search(new RegExp(`message\\s+${m}\\s*\\{`));
    if (start < 0) continue;
    let depth = 0, j = text.indexOf("{", start), end = j;
    for (; end < text.length; end++) { if (text[end] === "{") depth++; else if (text[end] === "}" && --depth === 0) break; }
    const body = text.slice(j + 1, end);
    for (const line of body.split("\n")) {
      const f = /^\s*(?:repeated\s+)?[\w.]+\s+(\w+)\s*=\s*(\d+)/.exec(line);
      if (f) fieldNo[`${m}.${f[1]}`] = Number(f[2]);
    }
  }
  const en = /enum\s+ImgFormat\s*\{([^}]*)\}/.exec(text);
  if (en) { console.log("PROTO enum ImgFormat " + en[1].replace(/\/\/[^\n]*/g, "").replace(/\s+/g, " ")); for (const m of en[1].matchAll(/(\w+)\s*=\s*(\d+)/g)) imgFormats.push([m[1], Number(m[2])]); }
  const svc = /service\s+EmulatorController/.test(text);
  row("grpc", "proto", { file, package: pkg, service_found: svc, fields: JSON.stringify(fieldNo) });
  for (const n of ["streamScreenshot", "getScreenshot", "sendTouch", "sendKey", "sendMouse"]) {
    const m = new RegExp(`rpc\\s+${n}\\s*\\([^)]*\\)\\s*returns\\s*\\([^)]*\\)`).exec(text);
    console.log(`PROTO ${m ? m[0].replace(/\s+/g, " ") : n + " (absent)"}`);
  }
  return file;
}
const N = (k: string, d: number) => fieldNo[k] ?? d;
const enc = {
  imageFormat: (o: { w?: number; h?: number; fmt?: number }) => [...fInt(N("ImageFormat.format", 1), o.fmt ?? 0), ...fInt(N("ImageFormat.width", 3), o.w ?? 0), ...fInt(N("ImageFormat.height", 4), o.h ?? 0)], // format 0 = PNG
  touch: (x: number, y: number, pressure: number) => [...fInt(N("Touch.x", 1), x), ...fInt(N("Touch.y", 2), y), ...fInt(N("Touch.identifier", 3), 0), ...fInt(N("Touch.pressure", 4), pressure)],
  touchEvent: (x: number, y: number, pressure: number) => fLen(N("TouchEvent.touches", 1), enc.touch(x, y, pressure)),
  keyText: (s: string) => [...fInt(N("KeyboardEvent.eventType", 2), 2) /* keypress */, ...fStr(N("KeyboardEvent.text", 5), s)],
};

// ------------------------------------------------------------------ gRPC over h2c: two transports with one shape
type CallOpts = { token?: string | null; streamMs?: number; timeoutMs?: number };
type CallRes = { gotResponse: boolean; grpcStatus: string; httpStatus: string; msgs: number; bytes: number; firstMs: number; first?: Buffer; last?: Buffer; error?: string };
const frame = (msg: number[]) => Buffer.from([0, ...[24, 16, 8, 0].map((s) => (msg.length >>> s) & 255), ...msg]);
function parseFrames(st: { buf: Buffer }, chunk: Buffer, cb: (m: Buffer) => void) {
  st.buf = Buffer.concat([st.buf, chunk]);
  while (st.buf.length >= 5) {
    const len = st.buf.readUInt32BE(1);
    if (st.buf.length < 5 + len) break;
    cb(st.buf.subarray(5, 5 + len));
    st.buf = st.buf.subarray(5 + len);
  }
}
function newRes(): CallRes { return { gotResponse: false, grpcStatus: "none", httpStatus: "none", msgs: 0, bytes: 0, firstMs: -1 }; }

function callH2(method: string, body: number[], o: CallOpts): Promise<CallRes> {
  return new Promise((resolve) => {
    const res = newRes(); const t0 = now(); const st = { buf: Buffer.alloc(0) };
    let done = false;
    const session = http2.connect(`http://127.0.0.1:${PORT}`);
    const finish = (e?: string) => { if (done) return; done = true; if (e) res.error = e; try { session.destroy(); } catch {} resolve(res); };
    session.on("error", (e: Error) => finish("session: " + e.message));
    const headers: Record<string, string> = { ":method": "POST", ":path": `/${SVC}/${method}`, "content-type": "application/grpc", te: "trailers" };
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    const req = session.request(headers);
    req.on("response", (h) => { res.gotResponse = true; res.httpStatus = String(h[":status"] ?? "?"); if (h["grpc-status"] !== undefined) res.grpcStatus = String(h["grpc-status"]); });
    req.on("trailers", (t) => { if (t["grpc-status"] !== undefined) res.grpcStatus = `${t["grpc-status"]}${t["grpc-message"] ? " " + t["grpc-message"] : ""}`; });
    req.on("data", (c: Buffer) => parseFrames(st, c, (m) => { if (res.msgs === 0) { res.firstMs = now() - t0; res.first = Buffer.from(m); } res.msgs++; res.bytes += m.length; res.last = Buffer.from(m); }));
    req.on("end", () => setTimeout(() => finish(), 20));
    req.on("error", (e: Error) => finish("req: " + e.message));
    req.end(frame(body));
    if (o.streamMs) setTimeout(() => { try { req.close(http2.constants.NGHTTP2_CANCEL); } catch {} setTimeout(() => finish(), 50); }, o.streamMs);
    setTimeout(() => finish(res.gotResponse ? undefined : "no answer in time"), (o.timeoutMs ?? 20_000) + (o.streamMs ?? 0));
  });
}

// A minimal HTTP/2 client (prior knowledge, no TLS): one stream, header values written as plain literals.
function hpackStr(s: string) { const b = Buffer.from(s); return Buffer.concat([Buffer.from(varintHp(b.length, 7, 0)), b]); }
function varintHp(n: number, prefixBits: number, first: number) { const max = (1 << prefixBits) - 1; if (n < max) return [first | n]; const out = [first | max]; n -= max; while (n >= 128) { out.push((n & 127) | 128); n >>= 7; } out.push(n); return out; }
function h2frame(type: number, flags: number, stream: number, payload: Buffer) {
  const h = Buffer.alloc(9); h.writeUIntBE(payload.length, 0, 3); h[3] = type; h[4] = flags; h.writeUInt32BE(stream, 5); return Buffer.concat([h, payload]);
}
function callRaw(method: string, body: number[], o: CallOpts): Promise<CallRes> {
  return new Promise((resolve) => {
    const res = newRes(); const t0 = now(); const st = { buf: Buffer.alloc(0) }; let inb = Buffer.alloc(0); let done = false;
    const sock = net.connect(PORT, "127.0.0.1");
    const finish = (e?: string) => { if (done) return; done = true; if (e) res.error = e; try { sock.destroy(); } catch {} resolve(res); };
    sock.on("error", (e) => finish("sock: " + e.message));
    sock.on("connect", () => {
      const hb: Buffer[] = [Buffer.from([0x83, 0x86])]; // :method POST, :scheme http (static table)
      const lit = (name: string, value: string) => Buffer.concat([Buffer.from([0x00]), hpackStr(name), hpackStr(value)]); // literal, new name, not indexed
      hb.push(Buffer.concat([Buffer.from(varintHp(4, 4, 0x00)), hpackStr(`/${SVC}/${method}`)])); // :path (name index 4)
      hb.push(Buffer.concat([Buffer.from(varintHp(1, 4, 0x00)), hpackStr(`127.0.0.1:${PORT}`)])); // :authority (name index 1)
      hb.push(lit("content-type", "application/grpc"), lit("te", "trailers"));
      if (o.token) hb.push(lit("authorization", `Bearer ${o.token}`));
      sock.write(Buffer.concat([Buffer.from("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"), h2frame(4, 0, 0, Buffer.alloc(0)), h2frame(1, 4, 1, Buffer.concat(hb)), h2frame(0, 1, 1, frame(body))]));
    });
    sock.on("data", (c: Buffer) => {
      inb = Buffer.concat([inb, c]);
      while (inb.length >= 9) {
        const len = inb.readUIntBE(0, 3), type = inb[3], flags = inb[4], sid = inb.readUInt32BE(5) & 0x7fffffff;
        if (inb.length < 9 + len) break;
        let p = inb.subarray(9, 9 + len); inb = inb.subarray(9 + len);
        if (type === 4 && !(flags & 1)) sock.write(h2frame(4, 1, 0, Buffer.alloc(0)));
        else if (type === 6 && !(flags & 1)) sock.write(h2frame(6, 1, 0, p));
        else if (type === 0 && sid === 1) {
          if (flags & 8) p = p.subarray(1, p.length - p[0]);
          const wu = Buffer.alloc(4); wu.writeUInt32BE(Math.max(1, len));
          sock.write(Buffer.concat([h2frame(8, 0, 0, wu), h2frame(8, 0, 1, wu)]));
          res.gotResponse = true;
          parseFrames(st, p, (m) => { if (res.msgs === 0) { res.firstMs = now() - t0; res.first = Buffer.from(m); } res.msgs++; res.bytes += m.length; res.last = Buffer.from(m); });
        } else if (type === 1 && sid === 1) {
          res.gotResponse = true;
          const s = p.toString("latin1"); const i = s.indexOf("grpc-status");
          if (i >= 0) res.grpcStatus = s.slice(i + 12, i + 12 + (p[i + 11] & 127));
          else if (flags & 1) res.grpcStatus = "unreadable(hpack)";
          if (res.httpStatus === "none") res.httpStatus = p[0] === 0x88 ? "200" : "hpack:" + p[0].toString(16);
          if (flags & 1) setTimeout(() => finish(), 20);
        } else if (type === 3 || type === 7) setTimeout(() => finish(), 20);
      }
    });
    sock.on("end", () => finish());
    if (o.streamMs) setTimeout(() => { try { const c = Buffer.alloc(4); c.writeUInt32BE(8); sock.write(h2frame(3, 0, 1, c)); } catch {} setTimeout(() => finish(), 50); }, o.streamMs);
    setTimeout(() => finish(res.gotResponse ? undefined : "no answer in time"), (o.timeoutMs ?? 20_000) + (o.streamMs ?? 0));
  });
}
const call = (m: string, b: number[], o: CallOpts = {}) => (TRANSPORT === "raw" ? callRaw(m, b, o) : callH2(m, b, o));

// ------------------------------------------------------------------ shared steps
let SIZE = { w: 1080, h: 2400 };
function readSize() {
  const m = /(\d+)x(\d+)/.exec(sh("wm size").out.toString());
  if (m) SIZE = { w: +m[1], h: +m[2] };
}
function resetToSettings() {
  sh("cmd uimode night no"); sh("input keyevent KEYCODE_HOME"); sh("am force-stop com.android.settings");
  sh("am start -a android.settings.SETTINGS");
}
function demoClock() {
  sh("settings put global sysui_demo_allowed 1");
  sh("am broadcast -a com.android.systemui.demo -e command enter");
  sh("am broadcast -a com.android.systemui.demo -e command clock -e hhmm 1200");
  sh("am broadcast -a com.android.systemui.demo -e command notifications -e visible false");
}
function findSearchTarget(): { x: number; y: number; src: string } {
  for (let i = 0; i < 4; i++) {
    const xml = adb("exec-out", "uiautomator", "dump", "/dev/tty").out.toString();
    for (const m of xml.matchAll(/<node [^>]*>/g)) {
      const n = m[0];
      if (/text="Search settings"|resource-id="[^"]*search[^"]*"/i.test(n)) {
        const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(n);
        if (b) return { x: Math.round((+b[1] + +b[3]) / 2), y: Math.round((+b[2] + +b[4]) / 2), src: "uiautomator" };
      }
    }
  }
  return { x: Math.round(SIZE.w / 2), y: Math.round(SIZE.h * 0.13), src: "fixed" };
}
type Still = () => Promise<Buffer>;
async function stable(still: Still) {
  let a = sha(await still());
  for (let i = 0; i < 8; i++) { await sleep(600); const b = sha(await still()); if (a === b) return b; a = b; }
  return a;
}
async function judge(path: string, step: string, still: Still, act: () => Promise<unknown>, extra: Record<string, unknown> = {}) {
  const before = await stable(still);
  const t = now();
  await act();
  const sent = now() - t;
  let changedMs = -1, after = before;
  while (now() - t < 8000) {
    const h = sha(await still());
    if (h !== before) { changedMs = now() - t; after = h; break; }
    await sleep(80);
  }
  row(path, step, { changed: changedMs >= 0, latency_ms: changedMs >= 0 ? Math.round(changedMs) : "n/a", send_call_ms: Math.round(sent), before, after, ...extra });
  await sleep(1500);
}
function startMover(): ChildProcess {
  return spawn("bash", ["-c", "while true; do adb shell cmd uimode night yes >/dev/null 2>&1; sleep 1; adb shell cmd uimode night no >/dev/null 2>&1; sleep 1; done"], { stdio: "ignore" });
}

// ------------------------------------------------------------------ modes
async function modeEnv() {
  row("env", "load", { phase: "start", load_1_5_15: load(), cores: run("nproc", []).out.toString().trim() });
  row("env", "versions", { emulator: (() => { const r = run(EMU, ["-version"]); return (r.out.toString() + r.err).split("\n").find((l) => /version/i.test(l)) ?? "?"; })(), adb: run("adb", ["version"]).out.toString().split("\n")[0], bun: Bun.version, kernel: run("uname", ["-r"]).out.toString().trim() });
  const t0 = Number(process.env.T0 ?? 0);
  const up = sh("cat /proc/uptime").out.toString().split(" ")[0];
  row("env", "boot", { action_start_to_trial_start_s: t0 ? Math.round(Date.now() / 1000 - t0) : "n/a", guest_uptime_s: up, boot_completed: sh("getprop sys.boot_completed").out.toString().trim(), sdk: sh("getprop ro.build.version.sdk").out.toString().trim(), abi: sh("getprop ro.product.cpu.abi").out.toString().trim() });
  loadProto();
  const ss = run("bash", ["-c", `ss -ltn 2>/dev/null | grep -E ':${PORT}\\b' || echo none`]).out.toString().trim();
  row("grpc", "listen", { ss: ss.replace(/\s+/g, " ") });
  const ini = run("bash", ["-c", "find $HOME/.android ${XDG_RUNTIME_DIR:-/nonexistent} /tmp ${ANDROID_AVD_HOME:-/nonexistent} -maxdepth 5 -name 'pid_*.ini' 2>/dev/null | head -3"]).out.toString().trim();
  const keys = ini ? readFileSync(ini.split("\n")[0], "utf8").split("\n").map((l) => l.split("=")[0]).filter(Boolean).join(",") : "";
  row("grpc", "discovery_file", { file: ini.split("\n")[0] || "none", keys });
}

async function modeAdb() {
  const P = "adb";
  readSize(); demoClock();
  row(P, "screen", { size: `${SIZE.w}x${SIZE.h}` });
  row("env", "load", { phase: "adb_start", load_1_5_15: load() });
  resetToSettings(); await sleep(3000);
  const still: Still = async () => adb("exec-out", "screencap", "-p").out;
  // stills
  try {
    const first = adb("exec-out", "screencap", "-p");
    row(P, "still", { first_frame_ms: Math.round(first.ms), bytes: first.out.length, frame_wxh: pngDims(first.out), format: "png" });
    const mover = startMover(); const t = now(); let n = 0, total = 0; const seen = new Set<string>();
    while (now() - t < STREAM_MS) { const o = adb("exec-out", "screencap", "-p").out; total += o.length; seen.add(sha(o)); n++; }
    mover.kill();
    row(P, "stills_loop", { frames_10s: n, avg_fps: (n / ((now() - t) / 1000)).toFixed(2), bytes_10s: total, distinct_frames: seen.size, avg_frame_bytes: n ? Math.round(total / n) : 0, screen_moving: "uimode night toggled every second" });
  } catch (e) { fail(P, "still", e); }
  // h264 stream
  try {
    const mover = startMover();
    const t = now(); let first = -1, frames = 0, bytes = 0, tail = Buffer.alloc(0), nals = 0, gotSps = false;
    const p = spawn("adb", ["exec-out", "screenrecord", "--output-format=h264", "--time-limit", "10", "-"], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = ""; p.stderr.on("data", (c) => (stderr += c));
    p.stdout.on("data", (c: Buffer) => {
      bytes += c.length;
      const b = Buffer.concat([tail, c]);
      for (let i = 0; i + 3 < b.length; i++) {
        if (b[i] === 0 && b[i + 1] === 0 && (b[i + 2] === 1 || (b[i + 2] === 0 && b[i + 3] === 1 && i + 4 < b.length))) {
          const off = b[i + 2] === 1 ? i + 3 : i + 4; const type = b[off] & 31; nals++;
          if (type === 7) gotSps = true;
          if (type === 1 || type === 5) { frames++; if (first < 0) first = now() - t; }
          i = off;
        }
      }
      tail = b.subarray(Math.max(0, b.length - 4));
    });
    await new Promise<void>((r) => { p.on("close", () => r()); setTimeout(() => { try { p.kill(); } catch {} r(); }, 14_000); });
    mover.kill();
    const el = (now() - t) / 1000;
    if (frames > 0) row(P, "stream", { format: "h264 annexb (screenrecord)", frames_10s: frames, avg_fps: (frames / Math.min(10, el)).toFixed(2), first_frame_ms: Math.round(first), frame_wxh: `${SIZE.w}x${SIZE.h} (display size, screenrecord default)`, bytes_10s: bytes, nal_units: nals, sps_seen: gotSps });
    else fail(P, "stream", "no frame NAL units seen", { bytes_10s: bytes, stderr: q(stderr) });
  } catch (e) { fail(P, "stream", e); }
  // tap, then type
  try {
    resetToSettings(); await sleep(3000);
    const tgt = findSearchTarget();
    await judge(P, "tap", still, async () => adb("shell", "input", "tap", String(tgt.x), String(tgt.y)), { target: `${tgt.x},${tgt.y}`, target_src: tgt.src, via: "adb shell input tap", poll_source: "adb screencap" });
    await judge(P, "text", still, async () => adb("shell", "input", "text", "hello"), { text: "hello", via: "adb shell input text", poll_source: "adb screencap" });
  } catch (e) { fail(P, "tap_text", e); }
  row("env", "load", { phase: "adb_end", load_1_5_15: load() });
}

function discoverToken(): string | null {
  const ini = run("bash", ["-c", "find $HOME/.android ${XDG_RUNTIME_DIR:-/nonexistent} /tmp ${ANDROID_AVD_HOME:-/nonexistent} -maxdepth 5 -name 'pid_*.ini' 2>/dev/null | head -1"]).out.toString().trim();
  if (!ini) return null;
  const m = /^grpc\.token=(.*)$/m.exec(readFileSync(ini, "utf8"));
  return m ? m[1].trim() : null;
}
async function modeGrpc() {
  const P = "grpc";
  row(P, "transport", { requested: TRANSPORT === "raw" ? "hand-written http2 over node:net" : "node:http2 (Bun)" });
  loadProto();
  readSize();
  row("env", "load", { phase: "grpc_start", load_1_5_15: load() });
  // 1. token probes (the emulator was started with -grpc-use-token)
  const token = discoverToken();
  row(P, "token_in_discovery_file", { found: token !== null, length: token?.length ?? 0 });
  const probe = (tok: string | null) => call("getScreenshot", enc.imageFormat({ w: 90, h: 200 }), { token: tok, timeoutMs: 20_000 });
  const none = await probe(null);
  if (!none.gotResponse) { fail(P, "transport", none.error ?? "no response", { transport: TRANSPORT }); return; }
  writeFileSync(`${WORK}/grpc_transport_ok`, "1");
  row(P, "token_probe", { presented: "none", http_status: none.httpStatus, grpc_status: none.grpcStatus, frames: none.msgs, accepted: none.msgs > 0 });
  const bad = await probe("not-the-token");
  row(P, "token_probe", { presented: "wrong Bearer", http_status: bad.httpStatus, grpc_status: bad.grpcStatus, frames: bad.msgs, accepted: bad.msgs > 0 });
  const good = token ? await probe(token) : null;
  if (good) row(P, "token_probe", { presented: "authorization: Bearer <grpc.token from the discovery ini>", http_status: good.httpStatus, grpc_status: good.grpcStatus, frames: good.msgs, accepted: good.msgs > 0 });
  else fail(P, "token_probe", "no grpc.token found in the discovery file");
  const useTok = token && good && good.msgs > 0 ? token : none.msgs > 0 ? null : token;
  row(P, "token_summary", { required: none.msgs === 0, presented_as: useTok ? "authorization: Bearer <token> (HTTP/2 header)" : "n/a" });
  // 2. stills
  const getShot = async (o: { w?: number; h?: number } = {}) => {
    const r = await call("getScreenshot", enc.imageFormat(o), { token: useTok });
    if (!r.last) throw new Error(`no image (grpc-status ${r.grpcStatus} ${r.error ?? ""})`);
    return r;
  };
  const imgBytes = (m: Buffer) => { const f = decode(m).filter((x) => x.wire === 2 && x.bytes); f.sort((a, b) => b.bytes!.length - a.bytes!.length); return { img: f[0]?.bytes ?? Buffer.alloc(0), fields: decode(m).map((x) => `${x.num}:${x.wire}`).join(",") }; };
  demoClock(); resetToSettings(); await sleep(3000);
  const still: Still = async () => Buffer.from(imgBytes((await getShot()).last!).img);
  try {
    const f = await getShot();
    const { img, fields } = imgBytes(f.last!);
    row(P, "still", { first_frame_ms: Math.round(f.firstMs), bytes: img.length, frame_wxh: pngDims(img), format: "png (native size)", message_fields: fields });
    const mover = startMover(); const t = now(); let n = 0, total = 0; const seen = new Set<string>();
    while (now() - t < STREAM_MS) { const im = imgBytes((await getShot()).last!).img; total += im.length; seen.add(sha(im)); n++; }
    mover.kill();
    row(P, "stills_loop", { frames_10s: n, avg_fps: (n / ((now() - t) / 1000)).toFixed(2), bytes_10s: total, distinct_frames: seen.size, avg_frame_bytes: n ? Math.round(total / n) : 0, screen_moving: "uimode night toggled every second" });
  } catch (e) { fail(P, "still", e); }
  // 3. stream, native and scaled
  for (const v of [{ name: "png native", w: 0, h: 0 }, { name: "png half size", w: Math.round(SIZE.w / 2), h: Math.round(SIZE.h / 2) }]) {
    try {
      const mover = startMover();
      const r = await call("streamScreenshot", enc.imageFormat(v), { token: useTok, streamMs: STREAM_MS });
      mover.kill();
      if (r.msgs === 0) { fail(P, "stream", r.error ?? `no frames (grpc-status ${r.grpcStatus})`, { format: v.name.replace(/ /g, "_") }); continue; }
      const { img } = imgBytes(r.first!);
      row(P, "stream", { format: v.name.replace(/ /g, "_"), frames_10s: r.msgs, avg_fps: (r.msgs / 10).toFixed(2), first_frame_ms: Math.round(r.firstMs), frame_wxh: pngDims(img), bytes_10s: r.bytes, avg_frame_bytes: Math.round(r.bytes / r.msgs) });
    } catch (e) { fail(P, "stream", e, { format: v.name.replace(/ /g, "_") }); }
  }
  // 3b. every image format the proto names, one half-size still each
  for (const [name, val] of imgFormats) {
    try {
      const t = now();
      const r = await call("getScreenshot", enc.imageFormat({ w: Math.round(SIZE.w / 2), h: Math.round(SIZE.h / 2), fmt: val }), { token: useTok });
      if (!r.last) { fail(P, "format", r.error ?? `no image (grpc-status ${r.grpcStatus})`, { format: name }); continue; }
      const { img } = imgBytes(r.last);
      row(P, "format", { format: name, enum: val, bytes: img.length, ms: Math.round(now() - t), frame_wxh: pngDims(img), is_png: pngDims(img) !== "n/a" });
    } catch (e) { fail(P, "format", e, { format: name }); }
  }
  // 4. tap, then type
  try {
    resetToSettings(); await sleep(3000);
    const tgt = findSearchTarget();
    await judge(P, "tap", still, async () => {
      await call("sendTouch", enc.touchEvent(tgt.x, tgt.y, 1), { token: useTok });
      await sleep(60);
      return call("sendTouch", enc.touchEvent(tgt.x, tgt.y, 0), { token: useTok });
    }, { target: `${tgt.x},${tgt.y}`, target_src: tgt.src, via: "sendTouch down+up (60 ms apart)", poll_source: "grpc getScreenshot" });
    await judge(P, "text", still, async () => call("sendKey", enc.keyText("hello"), { token: useTok }), { text: "hello", via: "sendKey eventType=keypress text", poll_source: "grpc getScreenshot" });
  } catch (e) { fail(P, "tap_text", e); }
  row("env", "load", { phase: "grpc_end", load_1_5_15: load() });
}

async function modeEnd() {
  row("env", "load", { phase: "end", load_1_5_15: load() });
  for (const f of ["grpc-use-token", "grpc-use-jwt", "grpc-allowlist", "grpc"]) {
    const r = run(EMU, [`-help-${f}`]);
    const txt = (r.out.toString() + r.err).trim().split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 14).join(" | ");
    console.log(`HELP -${f}: ${txt.slice(0, 1200)}`);
  }
}

try {
  if (MODE === "env") await modeEnv();
  else if (MODE === "adb") await modeAdb();
  else if (MODE === "grpc") await modeGrpc();
  else if (MODE === "end") await modeEnd();
  else console.log("usage: trial.ts env|adb|grpc [h2|raw]|end");
} catch (e) {
  fail(MODE || "?", "uncaught", e);
}
process.exit(0);
