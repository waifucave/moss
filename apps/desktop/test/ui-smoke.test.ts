// The app for real, in Electron, against the fake daemon: the default shell from lane F's plugins drawn in layers, a
// third-party part in a layer of its own, the packaged app, and the pair (the app starts the daemon, starts it again
// after a crash, and Quit stops both).
//
// CI runs it (CI=true and MOSS_UI_TESTS=1, the app job in .github/workflows/ci.yml; Linux under xvfb). Locally it
// runs only when MOSS_UI_LOCAL_ELECTRON names an Electron that can never come to the front (a copy with
// LSBackgroundOnly on macOS); every run is headless: no window shown, no Dock or tray icon, no focus (plan §8).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readCalls } from "./fake-core/fake-daemon";
import { IPV6_REACHABILITY_PROBE, offMachine, readNetLog } from "./netlog";
import { FIXTURES, mossViews, folderView } from "./fake-core/registry";
import { FAKE_CODE_SESSION } from "./fake-core/fake-daemon";
import { typedSwap } from "./typed-swap";

/** `src/layer/place.ts`. */
const PREPARING = "This part is being prepared…";

const root = join(import.meta.dir, "..");
const ci = process.env.CI === "true" && process.env.MOSS_UI_TESTS === "1";
const localElectron = process.env.MOSS_UI_LOCAL_ELECTRON;
const enabled = ci || (localElectron !== undefined && localElectron !== "");
const version = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version;
const exe = process.platform === "win32" ? ".exe" : "";

interface Frame { origin: string; node: boolean; bridge: string; shell: boolean; sidebar: boolean; conversation: boolean; composer: boolean; frames: number; parts: { layer: string; height: number; told: boolean }[]; accent: string; insetTop: string; sheets: number; themed: string; bar?: { opaque: boolean; blur: string }; text: string; url: string; osPid: number; sandboxed: boolean | null }
interface Smoke { ok: boolean; frames: Frame[]; [key: string]: unknown }

let work: string;
let fakeCore: string;
const registries: Record<string, string> = {};
const homes: string[] = [];

function electron(): string {
  return localElectron !== undefined && localElectron !== "" ? localElectron : (createRequire(join(root, "package.json"))("electron") as string);
}

/** A local run's Electron must never come to the front: on macOS a copy whose Info.plist sets `LSBackgroundOnly`
 *  (`bun run scripts/background-electron.ts` makes one). The test refuses any other. */
function refuseForegroundElectron(): void {
  if (ci || process.platform !== "darwin") return;
  const plist = join(dirname(dirname(localElectron!)), "Info.plist");
  const value = spawnSync("plutil", ["-extract", "LSBackgroundOnly", "raw", plist], { encoding: "utf8" });
  if (value.status !== 0 || value.stdout.trim() !== "true") {
    throw new Error(`MOSS_UI_LOCAL_ELECTRON (${localElectron}) is not a background-only Electron; make one with \`bun run scripts/background-electron.ts <dir>\``);
  }
}

function home(): string {
  // Short, for the Unix socket's path limit.
  const h = mkdtempSync(join(tmpdir(), "ce1-"));
  homes.push(h);
  return h;
}

function env(h: string, registry: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, MOSS_HOME: h, MOSS_DAEMON_BIN: fakeCore, MOSS_FAKE_UI: registries[registry], ELECTRON_ENABLE_LOGGING: "1", ...extra };
  delete e.MOSS_PROFILE;
  delete e.ELECTRON_RUN_AS_NODE;
  delete e.MOSS_APP_TOKEN;
  return e;
}

function smoke(executable: string, args: string[], registry: string, extra: Record<string, string> = {}): { status: number | null; ended?: string; facts: Smoke | undefined; output: string; all: string; home: string; netlog: string } {
  const h = home();
  const out = join(h, "smoke.json");
  // Every run records a net log: what it sent off the machine is asserted (none of it beyond loopback).
  const netlog = join(h, "net.json");
  const began = Date.now();
  const r = spawnSync(executable, [...args, "--moss-smoke", `--log-net-log=${netlog}`], { env: env(h, registry, { MOSS_SMOKE_OUT: out, ...extra }), encoding: "utf8", timeout: 100_000, killSignal: "SIGKILL" });
  const facts = existsSync(out) ? (JSON.parse(readFileSync(out, "utf8")) as Smoke) : undefined;
  const all = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`;
  // A run a signal ended has no status: which signal, how far it had come and the system's own crash report say why.
  const ended = r.status === 0 ? undefined : howItEnded({ status: r.status, signal: r.signal, pid: r.pid, began, home: h, all });
  return { status: r.status, ...(ended !== undefined ? { ended } : {}), facts, output: all.slice(-6000), all, home: h, netlog };
}

/** Why a run did not end with 0, in one text: its status or the signal that ended it, how long it ran, whether it had said its facts, the
 *  last things its daemon was asked, macOS's crash report of that very process (written a moment after it), and its last output. */
function howItEnded(o: { status: number | null; signal: NodeJS.Signals | null; pid: number; began: number; home: string; all: string }): string {
  const lines = [`the app (pid ${o.pid}) ended with ${o.signal !== null ? `signal ${o.signal}` : `status ${o.status}`} after ${Date.now() - o.began} ms`];
  lines.push(`its facts were ${existsSync(join(o.home, "smoke.json")) ? "written" : "never written"} before that`);
  lines.push(`its daemon's last events: ${readCalls(o.home).slice(-8).map((c) => (c.event === "request" ? String(c.method) : c.event)).join(", ") || "none"}`);
  if (process.platform === "darwin" && o.signal !== null) lines.push(crashReport(o.pid, o.began));
  if (process.platform === "win32" && o.status !== 0) lines.push(windowsCrash(o.began));
  // The words the frames log at every quit bury the last of the app's own: those are given first.
  const own = o.all.split("\n").filter((l) => /^\[|FATAL|ERROR|Check failed|uncaught/i.test(l));
  lines.push("its last own lines:", ...own.slice(-25).map((l) => `  ${l.slice(0, 300)}`));
  return lines.join("\n");
}

/** What Windows wrote down of programs that crashed since `began`: the fault's code and the module it was in. (Bun gives the last byte of an exit code alone: a
 *  crash over memory that isn't the program's, 0xC0000005, reads as 5.) */
function windowsCrash(began: number): string {
  const ask = `Start-Sleep 3; Get-WinEvent -FilterHashtable @{LogName='Application';ProviderName='Application Error';StartTime=[DateTimeOffset]::FromUnixTimeMilliseconds(${began}).LocalDateTime} -MaxEvents 3 | ForEach-Object { $_.Message }`;
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ask], { encoding: "utf8", timeout: 30_000 });
  return `Windows' own word on a crash: ${(r.stdout ?? "").replace(/\s+/g, " ").trim().slice(0, 1_500) || "none"}`;
}

/** macOS's report of process `pid`'s crash (~/Library/Logs/DiagnosticReports), cut to its reason and the crashed thread's frames. */
function crashReport(pid: number, began: number): string {
  const dir = join(homedir(), "Library", "Logs", "DiagnosticReports");
  const end = Date.now() + 15_000;
  do {
    for (const f of existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".ips")) : []) {
      try {
        if (statSync(join(dir, f)).mtimeMs < began) continue;
        // Two JSON documents: one line of header, then the report.
        const text = readFileSync(join(dir, f), "utf8");
        const c = JSON.parse(text.slice(text.indexOf("\n") + 1)) as { pid?: number; exception?: unknown; termination?: unknown; faultingThread?: number; threads?: { name?: string; queue?: string; frames?: { symbol?: string; imageIndex?: number; imageOffset?: number }[] }[]; usedImages?: { name?: string }[] };
        if (c.pid !== pid) continue;
        const thread = c.threads?.[c.faultingThread ?? 0];
        const frames = (thread?.frames ?? []).slice(0, 25).map((x) => `  ${c.usedImages?.[x.imageIndex ?? -1]?.name ?? "?"} ${x.symbol ?? `+0x${(x.imageOffset ?? 0).toString(16)}`}`);
        return [`crash report ${f}: ${JSON.stringify(c.exception)} ${JSON.stringify(c.termination ?? null)}; thread ${c.faultingThread} ${thread?.name ?? thread?.queue ?? ""}`, ...frames].join("\n");
      } catch { /* not whole yet, or not a report */ }
    }
    spawnSync("sleep", ["0.5"]);
  } while (Date.now() < end);
  return `macOS wrote no crash report for it within 15 s (${dir})`;
}

/** Nothing left the machine: no lookup, socket or request beyond loopback (and `allowed`, the probe's control). */
function expectQuiet(r: ReturnType<typeof smoke>, allowed: Parameters<typeof offMachine>[1] = {}): ReturnType<typeof readNetLog> {
  expect(existsSync(r.netlog), r.output).toBe(true);
  const activity = readNetLog(r.netlog);
  expect(activity.events, "the net log recorded nothing").toBeGreaterThan(0);
  expect(offMachine(activity, allowed)).toEqual({ lookups: [], sockets: [], requests: [] });
  // Loopback is allowed above, so the spellchecker's own word is checked too: no dictionary download began (asserted
  // on the whole run's output: a fast run's tail can cut an early line off).
  expect(r.all).not.toContain("began a dictionary download");
  return activity;
}

function expectShell(r: ReturnType<typeof smoke>, opts: { safeMode?: boolean } = {}): Frame {
  expect(r.facts, r.output).toBeDefined();
  const f = r.facts!;
  expect(f, r.output).toMatchObject({ ok: true, profile: "dist", appId: "com.waifucave.moss.code", name: "MOSS Code", visibleWindows: 0, pair: "connected", safeMode: opts.safeMode ?? false });
  // The main window, one per surface (the island and the pill are moss's; they stay hidden), and one per background
  // part that runs (MOSS Voice's player; hidden too).
  expect(f.windows).toBe(1 + (f.surfaces as unknown[]).length + (f.backgrounds as unknown[]).length);
  const rootFrame = f.frames.find((x) => x.origin === "moss-core://app");
  const shell = f.frames.find((x) => x.origin === "moss-plugin://moss");
  expect(rootFrame, r.output).toBeDefined();
  expect(shell, r.output).toMatchObject({ shell: true, sidebar: true, conversation: true, bridge: "object" });
  // The shell is its own layer: a process other than the root's.
  expect(shell!.osPid).not.toBe(rootFrame!.osPid);
  for (const frame of f.frames) {
    expect(frame.node, frame.origin).toBe(false);
    // The OS reports a process's sandbox on macOS and Windows only.
    if (process.platform !== "linux") expect(frame.sandboxed, frame.origin).toBe(true);
  }
  // The screen add-on loads in Electron's own Node on a Mac (the build makes it there), and reads the housing or none.
  const housing = f.housing as { addOn: boolean; notch: { width: number; height: number } | null } | undefined;
  if (process.platform === "darwin") expect(housing?.addOn, r.output).toBe(true);
  else expect(housing).toEqual({ addOn: false, notch: null });
  if (housing?.notch != null) expect(housing.notch.width).toBeGreaterThan(0);
  // The frame's variables reach the layer, and the base theme's CSS dresses it (scoped by `@scope` to the part).
  expect(shell!.insetTop).toBe("45px");
  expect(shell!.sheets, r.output).toBeGreaterThanOrEqual(1);
  expect(shell!.themed).toBe("optimizelegibility");
  return shell!;
}

/** What a layer's console said about a part that stopped (the SDK's boundary logs `the part <name> stopped` with the error): a failing
 *  page test shows it, so "This part stopped." is never the whole message. */
function stoppedWhy(r: { all: string }): string {
  return r.all.split("\n").filter((l) => /layers: the part .* stopped/.test(l)).slice(0, 6).join("\n");
}

function expectBothStopped(r: ReturnType<typeof smoke>): void {
  expect(r.status, `${r.ended ?? ""}\n${r.output}`).toBe(0);
  const calls = readCalls(r.home).map((c) => (c.event === "request" ? `request ${String(c.method)}` : c.event));
  expect(calls).toContain("autostart-enable");
  expect(calls).toContain("autostart-start");
  expect(calls).toContain("request pair.quit");
  expect(calls).toContain("daemon-quit");
}

beforeAll(() => {
  if (!enabled) return;
  if (!ci) refuseForegroundElectron();
  work = mkdtempSync(join(tmpdir(), "moss-ui-"));
  // Always built, never reused: an `out/` left from another commit (a bisect, a branch switch) has another SDK in its layer bundle
  // and fails in ways that look like the page's (a part that "stopped"). MOSS_UI_SKIP_BUILD=1 reuses it on purpose.
  if (process.env.MOSS_UI_SKIP_BUILD !== "1" || !existsSync(join(root, "out", "main", "index.js"))) {
    const built = spawnSync("bun", ["run", "scripts/build.ts"], { cwd: root, encoding: "utf8" });
    expect(built.status, built.stderr).toBe(0);
  }
  fakeCore = join(work, `moss-core${exe}`);
  const compiled = spawnSync("bun", ["build", "--compile", "--no-macros", join(import.meta.dir, "fake-core", "fake-daemon.ts"), "--outfile", fakeCore], { encoding: "utf8" });
  expect(compiled.status, compiled.stderr).toBe(0);
  // MOSS Code's window: the moss tree and no bot (lane MC); it opens on the fake's code session.
  const base = [...mossViews()];
  registries.default = join(work, "default.json");
  registries.fixture = join(work, "fixture.json");
  writeFileSync(registries.default, JSON.stringify({ plugins: base }));
  // An engine with a bot at work: a person's Quit asks first.
  registries.working = join(work, "working.json");
  writeFileSync(registries.working, JSON.stringify({ plugins: base, status: { bots: ["Luna"] } }));
  writeFileSync(registries.fixture, JSON.stringify({ plugins: [...base, folderView(join(FIXTURES, "fixture-composer")), folderView(join(FIXTURES, "fixture-surface"), 1001)] }));
  // The same two while the engine still builds their pages; the first one's is built a while after the app connected. And one that is only a button in the message box.
  const unbuilt = [folderView(join(FIXTURES, "fixture-composer")), folderView(join(FIXTURES, "fixture-surface"), 1001)].map(({ clientEntry: _, ...v }) => v);
  registries.preparing = join(work, "preparing.json");
  writeFileSync(registries.preparing, JSON.stringify({ plugins: [...base, unbuilt[0]], uiLater: { afterMs: 6_000, plugins: [...base, folderView(join(FIXTURES, "fixture-composer"))] } }));
  registries.waiting = join(work, "waiting.json");
  writeFileSync(registries.waiting, JSON.stringify({ plugins: [...base, unbuilt[0]] }));
  registries.button = join(work, "button.json");
  writeFileSync(registries.button, JSON.stringify({ plugins: [...base, { ...unbuilt[0], ui: [{ spot: "composer.action", key: "fixture", component: "FixtureComposer", title: "Fixture" }] }] }));
  // The same part as one of MOSS's own: an editor in a page of its own.
  registries.editor = join(work, "editor.json");
  writeFileSync(registries.editor, JSON.stringify({ plugins: [...base, { ...folderView(join(FIXTURES, "fixture-composer")), source: "bundled" }] }));
  registries.media = join(work, "media.json");
  writeFileSync(registries.media, JSON.stringify({ plugins: [...base, folderView(join(FIXTURES, "fixture-media"), 1006)] }));
  // The same page twice: as it is, and as a plugin that asks for cross-origin isolation in its manifest (`client.isolated`).
  const isolatedCopy = join(work, "fixture-isolated");
  cpSync(join(FIXTURES, "fixture-media"), isolatedCopy, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(isolatedCopy, "moss.json"), "utf8")) as { id: string; client: Record<string, unknown>; contributes: { ui: Record<string, unknown>[] } };
  manifest.id = "fixture-isolated";
  manifest.client.isolated = true;
  manifest.contributes.ui[0]!.id = "isolated";
  writeFileSync(join(isolatedCopy, "moss.json"), JSON.stringify(manifest));
  registries.isolation = join(work, "isolation.json");
  writeFileSync(registries.isolation, JSON.stringify({ plugins: [...base, folderView(join(FIXTURES, "fixture-media"), 1006), folderView(isolatedCopy, 1007)] }));
  registries.welcome = join(work, "welcome.json");
  writeFileSync(registries.welcome, JSON.stringify({ plugins: base, models: [{ id: "fixture-model", name: "Fixture Model", terms: "Use it kindly.", auth: [{ method: "api-key" }] }] }));
  registries.manage = join(work, "manage.json");
  writeFileSync(registries.manage, JSON.stringify({ plugins: [...base, folderView(join(FIXTURES, "fixture-composer"))], listPlugins: true }));
  registries.web = join(work, "web.json");
  writeFileSync(registries.web, JSON.stringify({ plugins: [...base, folderView(join(FIXTURES, "fixture-web"), 1005)] }));
  // A surface entry that opens only while its plugin's setting says so (`when.setting`), nothing to do with figures: on at
  // the start, turned off a few seconds after the app connects.
  const gated = join(work, "fixture-gated");
  cpSync(join(FIXTURES, "fixture-surface"), gated, { recursive: true });
  const gm = JSON.parse(readFileSync(join(gated, "moss.json"), "utf8")) as { id: string; contributes: { ui: Record<string, unknown>[] } };
  gm.id = "fixture-gated";
  gm.contributes.ui[0]!.id = "gated";
  gm.contributes.ui[0]!.when = { setting: { shown: true } };
  writeFileSync(join(gated, "moss.json"), JSON.stringify(gm));
  registries.gated = join(work, "gated.json");
  writeFileSync(registries.gated, JSON.stringify({ plugins: [...base, folderView(gated, 1008)], pluginSettings: { "fixture-gated": { shown: true } }, pluginSettingsLater: { afterMs: 4_000, pluginId: "fixture-gated", key: "shown", value: false } }));
  // A plugin's pinned download, laid out as the engine places it (`<…>/<name>/<sha256>/files`), generated here: a glue
  // module whose own relative import resolves under the download's base, and a boot script for a child frame.
  const SHA = "0".repeat(64);
  const dlFiles = join(work, "run", "plugin-downloads", "fixture-download", "tool", SHA, "files");
  mkdirSync(join(dlFiles, "snippets", "fixture-x"), { recursive: true });
  writeFileSync(join(dlFiles, "snippets", "fixture-x", "inline0.js"), "export const twice = (n) => n * 2;\n");
  writeFileSync(join(dlFiles, "glue.js"), "import { twice } from \"./snippets/fixture-x/inline0.js\";\nexport const answer = (n) => twice(n) + 2;\n");
  writeFileSync(join(dlFiles, "boot.js"), "window.fixtureBooted = 'yes';\n");
  registries.download = join(work, "download.json");
  writeFileSync(registries.download, JSON.stringify({ plugins: [...base, { ...folderView(join(FIXTURES, "fixture-download"), 1009), downloads: [{ name: "tool", sha256: SHA, folder: dlFiles }] }] }));
  registries.spin = join(work, "spin.json");
  writeFileSync(registries.spin, JSON.stringify({ plugins: [...base, folderView(join(FIXTURES, "fixture-spin"), 1004)] }));
  registries.dns = join(work, "dns.json");
  writeFileSync(registries.dns, JSON.stringify({ plugins: [...base, folderView(join(FIXTURES, "fixture-dns"), 1002), folderView(join(FIXTURES, "fixture-dns-control"), 1003)] }));
  // The build and the compile take longer than a hook's default 5 s on a slow runner; the hook's end then kills the build
  // ("killed 1 dangling process") and no test of this file runs.
}, 180_000);

// Windows holds the folder of a binary that has just exited for a moment (the compiled fake core here; EBUSY, as the CLI's compile-core
// cleanup met): the removal is tried again, bounded; any other error, or the last try's, is thrown.
function removeFolder(path: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (e) {
      if (attempt >= 10 || !["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    }
  }
}

afterAll(() => {
  // MOSS_UI_KEEP_HOMES=1 keeps each run's home (its log, net log and calls) for a look after a failure.
  if (process.env.MOSS_UI_KEEP_HOMES === "1") return;
  for (const h of homes) removeFolder(h);
  if (work !== undefined) removeFolder(work);
}, 30_000);

describe.if(enabled)("the app in Electron (UI test: CI, or locally with a background-only Electron)", () => {
  typedSwap(electron);

  test("a third-party page with the files capability picks a file, plays it from the media URL, runs WebAssembly from its folder and saves through the save picker", () => {
    const h = mkdtempSync(join(tmpdir(), "ce1-pick-"));
    homes.push(h);
    const video = join(h, "generated-testsrc.webm");
    copyFileSync(join(import.meta.dir, "fixtures", "media", "generated-testsrc.webm"), video);
    const pickFile = join(h, "answers.pick");
    // The first click opens a file; the second saves one: each answer is in the file the smoke's picker reads, by kind.
    const saved = join(h, "export.bin");
    writeFileSync(pickFile, `open=${video}\nsave=${saved}\n`);
    // A CI Linux runner has no GPU: Chromium gives a page WebGL there only through its software renderer (as the galleries' browser is
    // launched), so this run asks for it; macOS and Windows have a GL context of their own.
    const software = process.platform === "linux" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] : [];
    const r = smoke(electron(), [root, ...software], "media", { MOSS_SMOKE_LAYERS: "0", MOSS_SMOKE_INPUT: "click", MOSS_SMOKE_PICK_FILES: pickFile, MOSS_SMOKE_WAIT_TEXT: "video: 64x48|save: export.bin", MOSS_SMOKE_SETTLE_MS: "1500" });
    const surfaces = r.facts!.surfaces as { id: string; frames: Frame[] }[];
    const frame = surfaces.find((x) => x.id === "media")?.frames.find((x) => x.origin === "moss-plugin://fixture-media");
    expect(frame, r.output).toBeDefined();
    // The page held a token, the name and the size, never the path; the media URL answers a range, refuses one past the end,
    // and the video element played it from there.
    expect(frame!.text, stoppedWhy(r)).toContain("open: generated-testsrc.webm 4204 read token");
    expect(frame!.text).toContain("range: 206 bytes 0-9/4204 10");
    expect(frame!.text).toContain("past: 416");
    expect(frame!.text).toContain("video: 64x48 1.0s");
    // The save picker answered with a token for the one file, to write (nothing is written here: the host half's `files.write` is the core's).
    expect(frame!.text).toContain("save: export.bin write token");
    // What else a layer can do: WebAssembly from the plugin's own folder, a blob worker, WebCodecs (VP8), WebGL 2; no SharedArrayBuffer
    // (the layer isn't cross-origin isolated).
    expect(frame!.text).toContain("wasm: add(2,3)=5");
    expect(frame!.text).toContain("worker: x2=42");
    expect(frame!.text).toContain("sab: undefined/isolated=false");
    expect(frame!.text).toContain("webcodecs: vp8");
    expect(frame!.text).toContain("webgl: webgl2");
    // The core was told of the grant (the fake daemon has no `plugin.grant.add`, so main logged that and went on).
    const asked = readCalls(r.home).filter((c) => c.event === "request" && c.method === "plugin.grant.add");
    expect(asked.length).toBeGreaterThanOrEqual(1);
    expect(asked[0]!.params).toMatchObject({ pluginId: "fixture-media", kind: "file", access: "read" });
    expect(r.all).toContain("the core keeps no grants yet");
    expect(existsSync(saved)).toBe(false);
    expectQuiet(r);
  }, 120_000);

  test("a file dropped on a plugin page that holds files becomes a token, not a path", () => {
    const h = mkdtempSync(join(tmpdir(), "ce1-drop-"));
    homes.push(h);
    const video = join(h, "dropped.webm");
    copyFileSync(join(import.meta.dir, "fixtures", "media", "generated-testsrc.webm"), video);
    const software = process.platform === "linux" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] : [];
    const r = smoke(electron(), [root, ...software], "media", { MOSS_SMOKE_LAYERS: "0", MOSS_SMOKE_DROP: video, MOSS_SMOKE_WAIT_TEXT: "drop:", MOSS_SMOKE_SETTLE_MS: "1000" });
    const frame = (r.facts!.surfaces as { id: string; frames: Frame[] }[]).find((x) => x.id === "media")?.frames.find((x) => x.origin === "moss-plugin://fixture-media");
    expect(r.facts?.dropPhase, stoppedWhy(r) || r.output).toBe("sent");
    expect(r.facts?.visibleWindows).toBe(0);
    expect(frame!.text, stoppedWhy(r) || r.output).toContain("drop: dropped.webm read token");
    expect(frame!.text).not.toContain(h);
    const asked = readCalls(r.home).filter((c) => c.event === "request" && c.method === "plugin.grant.add");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.params).toMatchObject({ pluginId: "fixture-media", kind: "file", access: "read" });
  }, 120_000);

  test("only a plugin that asks for it gets a cross-origin isolated layer (SharedArrayBuffer); the media URL, sealed cards and the shell are as before", () => {
    const software = process.platform === "linux" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] : [];
    // Both pages' own lines are waited for (each page writes all its lines at once): "webgl:" alone was true as soon as ONE of
    // the two had drawn, and on a slow runner the other had not by the end of the settle (macOS, the merge queue's run 43724595940).
    const r = smoke(electron(), [root, ...software], "isolation", { MOSS_SMOKE_LAYERS: "0", MOSS_SMOKE_WAIT_TEXT: "sab: undefined/isolated=false|sab: function/isolated=true", MOSS_SMOKE_SETTLE_MS: "2500" });
    const surfaces = r.facts!.surfaces as { id: string; frames: Frame[] }[];
    const text = (id: string, origin: string) => surfaces.find((x) => x.id === id)?.frames.find((x) => x.origin === origin)?.text ?? "";
    expect(text("media", "moss-plugin://fixture-media"), stoppedWhy(r) || r.output).toContain("sab: undefined/isolated=false");
    expect(text("isolated", "moss-plugin://fixture-isolated"), stoppedWhy(r) || r.output).toContain("sab: function/isolated=true");
    // The rest of what a layer does is the same in both.
    for (const t of [text("media", "moss-plugin://fixture-media"), text("isolated", "moss-plugin://fixture-isolated")]) {
      expect(t).toContain("wasm: add(2,3)=5");
      expect(t).toContain("worker: x2=42");
    }
    expectShell(r);
    expectQuiet(r);
  }, 120_000);

  test("the default shell from F's plugins renders in the moss layer; the app starts the daemon and Quit stops both", () => {
    // The mounts it asserts are the ones it waits for: a placed part's mounts land a beat after its document draws.
    const r = smoke(electron(), [root], "default", { MOSS_SMOKE_WAIT_MOUNTS: "root:4,frame:4" });
    const shell = expectShell(r);
    expect(shell.composer).toBe(true);
    // It opens on the newest code session's tab (the fake's one), not a bot's.
    expect(shell.text).toContain(FAKE_CODE_SESSION.title);
    // MOSS Voice's player, a background part, is a root and a frame of its own.
    expect(r.facts!.mounts).toMatchObject({ root: 4, frame: 4 });
    expectBothStopped(r);
    expectQuiet(r);
  }, 120_000);

  test("drawn without graphics, the window's bar is opaque: a blur would let the sharp page through there", () => {
    const r = smoke(electron(), [root, "--disable-gpu"], "default", { MOSS_SMOKE_WAIT_MOUNTS: "root:4,frame:4" });
    const shell = expectShell(r);
    console.log(`bar without graphics (${process.platform}): Chromium says ${String(r.facts!.drawing)}; ${JSON.stringify(shell.bar)}`);
    expect(String(r.facts!.drawing)).not.toStartWith("enabled");
    expect(shell.bar).toEqual({ opaque: true, blur: "none" });
    expectBothStopped(r);
  }, 120_000);

  test("a third-party part renders in a layer of its own, in its own process, themed by its tab; surfaces and menus go through the core", () => {
    // Both menus answered: the composer's (in the main window) and the surface's (in its own window).
    const r = smoke(electron(), [root], "fixture", { MOSS_SMOKE_LAYERS: "1", MOSS_SMOKE_WAIT_TEXT: "Picked: second|Menu: second", MOSS_SMOKE_WAIT_MOUNTS: "root:5,frame:6", MOSS_TEST_MENU_PICK: "second", MOSS_SMOKE_INPUT: "1" });
    const shell = expectShell(r);
    const part = r.facts!.frames.find((x) => x.origin === "moss-plugin://fixture-composer");
    expect(part, r.output).toMatchObject({ bridge: "object", node: false });
    expect(part!.text).toContain("Send");
    expect(part!.text).toContain("Picked: second");
    expect(part!.osPid).not.toBe(shell.osPid);
    // It sits in a code session's tab, which wears the base theme as the shell around it does (no bot's theme).
    expect(part!.accent).toBe(shell.accent);
    // The themes' CSS reaches another layer's document too.
    expect(part!.sheets).toBeGreaterThanOrEqual(1);
    expect(part!.themed).toBe("optimizelegibility");
    // Surface windows: one per `app.surface` entry with a window, each with its own root, never shown headless. The
    // fixture's part sized its window and got its menu's answer through the core.
    const surfaces = r.facts!.surfaces as { id: string; visible: boolean; bounds: { width: number; height: number }; frames: Frame[] }[];
    const fixture = surfaces.find((x) => x.id === "fixture");
    expect(fixture, r.output).toMatchObject({ visible: false, bounds: { width: 360, height: 120 } });
    const surfaceFrame = fixture!.frames.find((x) => x.origin === "moss-plugin://fixture-surface");
    expect(surfaceFrame, r.output).toMatchObject({ text: "Menu: second", node: false, bridge: "object" });
    // The avatar plugin's on-screen figure (`when.setting: { screenUsed: true }`) has no window: no one put a figure on the screen.
    expect(surfaces.map((x) => x.id).sort()).toEqual(["fixture", "island", "pill"]);
    expect(r.facts!.mounts).toMatchObject({ root: 5, frame: 6 });
    for (const x of surfaces) expect(x.visible).toBe(false);
    // Menus wait for the user's input in their window: refused before the test's key press, shown after it. The log
    // lines are asserted on the run's whole output: the refused ones begin early, and a fast run's tail can cut them.
    expect(r.all).toContain("menu: refused (a menu needs the user's recent click or key press in its window)");
    // The composer's menu came from a frame inside the shell's frame: placed by each frame's offset, low in the window.
    const at = [...r.all.matchAll(/menu: 1 item\(s\) at (\d+),(\d+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
    expect(at.length, r.all).toBeGreaterThan(0);
    expect(at[0]!.y).toBeGreaterThan(300);
    expectBothStopped(r);
    expectQuiet(r);
  }, 120_000);

  test("while a plugin's page is still being built, its place says that the part is being prepared, with no error, and a button's place in the message box stays empty", () => {
    const r = smoke(electron(), [root], "waiting", { MOSS_SMOKE_LAYERS: "1", MOSS_SMOKE_WAIT_TEXT: PREPARING, MOSS_SMOKE_WAIT_PARTS: "tall" });
    const place = (x: ReturnType<typeof smoke>) => ({ text: x.facts!.frames.find((f) => f.origin === "moss-plugin://fixture-composer")?.text, height: x.facts!.frames.flatMap((f) => f.parts).find((p) => p.layer === "fixture-composer")?.height });
    expect(place(r), r.output).toEqual({ text: PREPARING, height: expect.any(Number) });
    // As tall as its one line, not a frame's stock 150.
    expect(place(r).height, r.output).toBeGreaterThan(20);
    expect(place(r).height, r.output).toBeLessThan(60);
    expect(stoppedWhy(r)).toBe("");
    const b = smoke(electron(), [root], "button", { MOSS_SMOKE_LAYERS: "1", MOSS_SMOKE_WAIT_PARTS: "1" });
    expect(place(b), b.output).toEqual({ text: "", height: 0 });
    expect(stoppedWhy(b)).toBe("");
  }, 240_000);

  test("once the page is built the part is there by itself", () => {
    const r = smoke(electron(), [root], "preparing", { MOSS_SMOKE_LAYERS: "1", MOSS_SMOKE_WAIT_TEXT: "Picked: second", MOSS_TEST_MENU_PICK: "second", MOSS_SMOKE_INPUT: "1" });
    const text = r.facts!.frames.find((x) => x.origin === "moss-plugin://fixture-composer")?.text;
    expect(text, r.output).toContain("Send");
    expect(text).not.toContain(PREPARING);
    expect(r.all).toContain("its plugin's client is built");
  }, 120_000);

  test("a surface entry with `when.setting` opens only while its plugin's setting holds, and closes when it no longer does", () => {
    const r = smoke(electron(), [root], "gated", { MOSS_SMOKE_WAIT_SURFACE_GONE: "gated" });
    expectShell(r);
    const opened = r.all.indexOf("surface: fixture-gated#gated opened");
    const closed = r.all.indexOf("surface: fixture-gated#gated closed");
    expect(opened, r.output).toBeGreaterThan(-1);
    expect(closed, r.output).toBeGreaterThan(opened);
    // The avatar plugin's on-screen figure, gated the same way on its `screenUsed` (off): never opened.
    expect(r.all).not.toContain("surface: moss/character#on-screen opened");
    expect((r.facts!.surfaces as { id: string }[]).map((x) => x.id)).not.toContain("gated");
  }, 120_000);

  test("a third-party layer that hangs has its process stopped; the app doesn't restart into safe mode", () => {
    // The layer hangs in its own handler; the window's `unresponsive` is raised by the run (index.ts says why), and
    // the app pings each document (3 s), stops the silent layer's process, and the census finds it gone.
    const r = smoke(electron(), [root], "spin", { MOSS_SMOKE_HANG: "spin", MOSS_SMOKE_WAIT_TEXT: "stopped drawing", MOSS_SMOKE_WAIT_MOUNTS: "root:4,frame:4" });
    expectShell(r);
    // The whole run's output: these lines come early in it, and a fast run's 6,000-character tail cuts them.
    expect(r.all).toContain("went unresponsive; not answering: fixture-spin");
    expect(r.all).toContain("stopping a hung layer's process");
    expect(r.all).not.toContain("restarting in safe mode");
    const spin = (r.facts!.surfaces as { id: string; frames: Frame[] }[]).find((x) => x.id === "spin");
    expect(spin?.frames.some((f) => f.text.includes("stopped drawing")), r.output).toBe(true);
    expect(r.facts!.safeMode).toBe(false);
    expectBothStopped(r);
    expectQuiet(r);
  }, 120_000);

  /** What the app said of its windows' parts, and what stood in the window at the end. */
  const partLines = (r: ReturnType<typeof smoke>): string => [
    ...r.all.split("\n").filter((l) => /^\[moss-app\] (?:layers|window)\b/.test(l) && !/height of|connected to the core/.test(l)),
    `at the end: ${(r.facts?.frames ?? []).map((f) => `${f.origin} ${f.osPid}${f.shell ? " shell" : ""}${f.composer ? " box" : ""}`).join(", ")}`,
  ].join("\n").slice(-4_000);
  const wordsKept = { words: "words that are not sent yet" };

  test("the process of the window's shell ends while words stand in its message box: the window is there again by itself, with the words", () => {
    const r = smoke(electron(), [root], "default", { MOSS_SMOKE_STOP: "ends" });
    const back = r.facts?.cameBack as { before: number; after: number; words?: string } | undefined;
    expect(back, partLines(r)).toMatchObject(wordsKept);
    expect(back!.after).not.toBe(back!.before);
    expect(partLines(r)).toMatch(/layers: m\d+ \(moss\/shell\) in window \d+ stopped \(its process ended(?:; \d+ MB a moment before)?\): it is loaded again, 1 of 3/);
    expectShell(r);
  }, 120_000);

  test("the process of the window's own page ends: the page is loaded again with all in it, and the words in its message box", () => {
    const r = smoke(electron(), [root], "default", { MOSS_SMOKE_STOP: "page" });
    expect(r.facts?.cameBack, partLines(r)).toMatchObject(wordsKept);
    expect(partLines(r)).toMatch(/layers: m\d+ \(core\) in window \d+ stopped \(its process ended; [a-z-]+, exit code -?\d+\): it is loaded again, 1 of 3/);
    expectShell(r);
  }, 120_000);

  test("the window's page loads anew while the app looks for lost pages: the window is there again by itself, with the words in its message box", () => {
    const r = smoke(electron(), [root], "default", { MOSS_SMOKE_STOP: "anew" });
    expect(r.facts?.cameBack, partLines(r)).toMatchObject(wordsKept);
    // The parts the old page had placed did not stop.
    expect(partLines(r)).toMatch(/layers: window \d+'s page was loaded anew/);
    expect(partLines(r)).not.toMatch(/layers: m\d+ \(\S+\) in window \d+ stopped/);
    expectShell(r);
  }, 120_000);

  test("the window's shell answers nothing after its start: its process is ended, and the window is there by itself", () => {
    const r = smoke(electron(), [root], "default", { MOSS_SMOKE_STOP: "silent", MOSS_SMOKE_SILENT_MS: "12000", MOSS_SMOKE_DEADLINE_MS: "70000" });
    const back = r.facts?.cameBack as { before: number; after: number } | undefined;
    expect(back, partLines(r)).toBeDefined();
    expect(back!.after).not.toBe(back!.before);
    expect(partLines(r)).toMatch(/layers: m\d+ \(moss\/shell\) in window \d+ stopped \(it answered nothing, so its process was ended\): it is loaded again, 1 of 3/);
    expect(r.all).not.toContain("restarting in safe mode");
    expectShell(r);
  }, 120_000);

  // Seen on Windows with the pill: its page ended while its part was loading, and the process MOSS's parts share then answered nothing in any window.
  test("a window's page ends while the process MOSS's parts share answers nothing: that process is ended at once, and the window is there by itself", () => {
    const r = smoke(electron(), [root], "default", { MOSS_SMOKE_STOP: "wedged" });
    const back = r.facts?.cameBack as { before: number; after: number } | undefined;
    expect(back, partLines(r)).toBeDefined();
    expect(back!.after).not.toBe(back!.before);
    expect(partLines(r)).toContain("layers: MOSS's parts answered nothing after a page ended");
    expect(r.all).not.toContain("restarting in safe mode");
    expectShell(r);
  }, 120_000);

  for (const [how, what] of [["held-own", "an editor's own process ends"], ["held-above", "the shell's process ends"], ["held-window", "the process of the window's own page ends"]] as const) {
    test(`${what} while the editor holds work that isn't saved: the editor is there again, and the bell says what was lost`, () => {
      const r = smoke(electron(), [root], "editor", { MOSS_SMOKE_STOP: how, MOSS_SMOKE_LAYERS: "1" });
      expect(r.facts?.toldOfLost, partLines(r)).toEqual(["Fixture composer stopped. Changes that weren't saved in it are lost, unless it offers you a copy."]);
      expect(partLines(r)).toMatch(/layers: unsaved work went with m\d+ \(\S+\): 1 part\(s\)/);
      expect(r.facts!.frames.some((f) => f.origin === "moss-plugin://fixture-composer"), partLines(r)).toBe(true);
      expectShell(r);
    }, 120_000);
  }

  // The pill has a line of its own there; the island gets one while it is away.
  for (const id of ["pill", "island"]) test(`the ${id}, whose page ended four times, is there again when its line in the tray's menu is pressed`, () => {
    const r = smoke(electron(), [root], "default", { MOSS_SMOKE_STOP: `surface-${id}` });
    expect(r.facts?.surfaceBack, partLines(r)).toBe(true);
    expect(r.all).toContain(`surface: moss/${id}#${id} keeps stopping; it is opened again in 10 minutes, or when it is asked for`);
    expectShell(r);
  }, 120_000);

  test("the welcome guide opens on a first start with no provider signed in; its terms come first, and a key goes only to the sign-in", () => {
    const key = "fixture-key-0123456789";
    const steps = [
      { check: '[data-moss-terms="fixture-model"]' },
      { fill: '[data-moss-key="fixture-model#0"]', value: key },
      { click: '[data-moss-save="fixture-model#0"]' },
    ];
    const r = smoke(electron(), [root], "welcome", { MOSS_SMOKE_ROOT_STEPS: JSON.stringify(steps), MOSS_SMOKE_WAIT_TEXT: "Saved. MOSS Code keeps the key" });
    expectShell(r);
    expect(r.all).toContain("welcome: this home isn't set up for a first reply; the setup guide opens");
    const rootFrame = r.facts!.frames.find((x) => x.origin === "moss-core://app")!;
    expect(rootFrame.text).toContain("Choose a provider");
    expect(rootFrame.text).toContain("Use it kindly.");
    expect(rootFrame.text).toContain("Signed in");
    const signIn = readCalls(r.home).find((c) => c.event === "request" && c.method === "plugin.auth.signIn");
    expect(signIn?.params).toEqual({ id: "fixture-model", index: 0, key: `<${key.length} characters>` });
    // The key reached the daemon's sign-in and nothing the app writes.
    expect(r.all).not.toContain(key);
    expectBothStopped(r);
    expectQuiet(r);
  }, 120_000);

  test("safe mode's plugin manager, from the core's own page: every plugin but the app's own, and one turned off", () => {
    const steps = [{ click: '[data-moss-turn-off="fixture-composer"]' }];
    const r = smoke(electron(), [root, "--safe-mode"], "manage", { MOSS_SMOKE_PAGE: "plugins", MOSS_SMOKE_ROOT_STEPS: JSON.stringify(steps), MOSS_SMOKE_WAIT_TEXT: "fixture-composer · Off" });
    expectShell(r, { safeMode: true });
    const rootFrame = r.facts!.frames.find((x) => x.origin === "moss-core://app")!;
    expect(rootFrame.text).toContain("Safe mode: only MOSS's own plugins run.");
    // The third-party plugin, now off, can still be removed; none of the app's own is listed.
    expect(rootFrame.text).toContain("fixture-composer · Off");
    expect(rootFrame.text).toContain("Remove");
    expect(rootFrame.text).not.toContain("moss/");
    expect(rootFrame.text).not.toContain("alpha");
    const turnedOff = readCalls(r.home).filter((c) => c.event === "request" && c.method === "plugin.setEnabled").map((c) => c.params);
    expect(turnedOff).toEqual([{ id: "fixture-composer", enabled: false }]);
    expectBothStopped(r);
    expectQuiet(r);
  }, 120_000);

  test("a web page entry shows in an isolated view of its own, in its own session, reaching nothing of the app's", () => {
    const r = smoke(electron(), [root], "web", { MOSS_SMOKE_WAIT_TEXT: "Fixture web page (scripted)" });
    expectShell(r);
    const web = r.facts!.web as { mount: string; url: string; visible: boolean; text: string }[];
    expect(web, r.output).toHaveLength(1);
    expect(web[0]!.url, r.all).toBe("moss-web://fixture-web/page.html");
    expect(web[0]!.text).toContain("Fixture web page (scripted)");
    expect(web[0]!.text).toContain("bridge: none; node: none");
    // The view is drawn over its part, in the window (shown, though the window itself never is in a headless run).
    expect(web[0]!.visible).toBe(true);
    expectBothStopped(r);
    expectQuiet(r);
  }, 120_000);

  test("a page imports a module of its own pinned download in its own realm, and runs another in a child frame of its own; `..` is refused", () => {
    const r = smoke(electron(), [root], "download", { MOSS_SMOKE_LAYERS: "0", MOSS_SMOKE_WAIT_TEXT: "realm: |frame: |dots: ", MOSS_SMOKE_SETTLE_MS: "1500" });
    const surfaces = r.facts!.surfaces as { id: string; frames: Frame[] }[];
    const frame = surfaces.find((x) => x.id === "download")?.frames.find((x) => x.origin === "moss-plugin://fixture-download");
    expect(frame, r.output).toBeDefined();
    console.log(`evidence: the download fixture's page says: ${frame!.text.slice(0, 400)}`);
    // The glue module came from /_x/ and its own import of ./snippets/… resolved there: answer = 20 * 2 + 2.
    expect(frame!.text, stoppedWhy(r)).toContain("realm: answer=42");
    // The boot script ran in the child frame's realm and set a value on the frame's window.
    expect(frame!.text).toContain("frame: booted=yes");
    expect(frame!.text).toContain("dots: refused:");
    expectBothStopped(r);
    expectQuiet(r);
  }, 120_000);

  test("a window that stays unresponsive while every document in it answers restarts the app into safe mode after the longer window", () => {
    // The GPU or compositor case: the window is said to be unresponsive (as Chromium says it), each document answers
    // its ping, and the longer window (60 s, shortened here) runs out. The relaunch itself is left out of the run.
    const r = smoke(electron(), [root], "default", { MOSS_SMOKE_UNRESPONSIVE: "1", MOSS_SMOKE_COMPOSITOR_MS: "1500", MOSS_SMOKE_SETTLE_MS: "5000", MOSS_SMOKE_NO_RESTART: "1" });
    expectShell(r);
    expect(r.all).toMatch(/went unresponsive; not answering: none/);
    expect(r.all).toContain("every document answers; it has 2 s to come back");
    expect(r.all).toContain("stayed unresponsive: restarting in safe mode");
    expect(r.all).not.toContain("stopping a hung layer's process");
    expectBothStopped(r);
    expectQuiet(r);
  }, 120_000);

  test("S9's DNS-prefetch probe: a layer looks up no host name; the same document without its allowlist does", () => {
    const guarded = "fixture-dns-probe.example";
    const control = "fixture-dns-control-probe.example";
    const r = smoke(electron(), [root], "dns", { MOSS_TEST_UNGUARDED_LAYERS: "fixture-dns-control", MOSS_SMOKE_WAIT_TEXT: `probe: ${guarded}|probe: ${control}`, MOSS_SMOKE_SETTLE_MS: "3000" });
    expectShell(r);
    const texts = (r.facts!.surfaces as { frames: Frame[] }[]).flatMap((x) => x.frames.map((f) => f.text));
    expect(texts, r.output).toContain(`probe: ${guarded}`);
    expect(texts, r.output).toContain(`probe: ${control}`);
    // The control's lookup is all: its DNS server (Chromium's own resolver, as on Windows, asks it on port 53) and the
    // resolver's IPv6 check it sets off (a UDP connect that sends nothing).
    const activity = expectQuiet(r, { lookups: [control], sockets: [IPV6_REACHABILITY_PROBE], ports: [53] });
    // The positive control reached the resolver, so the probe sees a lookup when one happens; the guarded one didn't.
    expect(activity.lookups, JSON.stringify(activity.lookups)).toContain(control);
    expect(activity.lookups).not.toContain(guarded);
    expectBothStopped(r);
  }, 120_000);

  test.if(ci)("the unsigned packaged app draws the same shell", () => {
    const dist = join(root, "out", "dist");
    const candidates = process.platform === "darwin"
      ? [join(dist, `mac-${process.arch}`, "MOSS Code.app", "Contents", "MacOS", "MOSS Code"), join(dist, "mac", "MOSS Code.app", "Contents", "MacOS", "MOSS Code")]
      : process.platform === "win32"
        ? [join(dist, "win-unpacked", "MOSS Code.exe")]
        : [join(dist, process.arch === "x64" ? "linux-unpacked" : `linux-${process.arch}-unpacked`, "moss-code")];
    const executable = candidates.find((c) => existsSync(c));
    expect(executable, "run `bun run dist` first (the app job does)").toBeDefined();
    // A packaged dist app ignores MOSS_DAEMON_BIN: it finds its daemon in its own resources, where lane M packages
    // it, so the fake goes there.
    const resources = process.platform === "darwin" ? join(dirname(dirname(executable!)), "Resources") : join(dirname(executable!), "resources");
    mkdirSync(join(resources, "daemon"), { recursive: true });
    copyFileSync(fakeCore, join(resources, "daemon", `moss-core${exe}`));
    // This run's net log (asserted below) is a switch the packaged app refuses (debug-guard.ts), unless this test
    // build's resources carry the marker and the run sets the opt-in. The release build has neither.
    writeFileSync(join(resources, "moss-test-build"), "");
    const r = smoke(executable!, [], "default", { MOSS_TEST_NETLOG: "1" });
    expectShell(r);
    expect(r.facts!).toMatchObject({ packaged: true, version });
    expectBothStopped(r);
    expectQuiet(r);
  }, 120_000);

  // The system ends the app as each one does it: Linux tells every process of it to end together, a Mac says so and then has the app quit, Windows says it to the
  // window. Nobody is at a question then: with a bot at work the app asks nothing, goes at once, and leaves the engine to the system. The harness would answer Cancel.
  // Also in the middle of its first loading, when its own pages are still being sent to its windows (leaving.ts).
  for (const [when, afterMs] of [["", 2_000], [", also while its pages load", 150]] as const) test(`a logout or a restart with a bot at work${when}: the app asks nothing, leaves at once with no crash, and doesn't tell the engine to quit`, async () => {
    const h = home();
    const netlog = join(h, "net.json");
    const ends = join(h, "system-ends");
    const began = Date.now();
    // Its own process group on Linux, so the signal reaches the app and its helpers and nothing else.
    const linux = process.platform === "linux";
    const app: ChildProcess = spawn(electron(), [root, "--moss-headless", `--log-net-log=${netlog}`], { env: env(h, "working", { MOSS_TEST_QUIT_CHOICE: "cancel", MOSS_SMOKE_SYSTEM_ENDS: ends }), stdio: ["ignore", "pipe", "pipe"], detached: linux });
    let output = "";
    app.stdout?.on("data", (d) => (output += d));
    app.stderr?.on("data", (d) => (output += d));
    const exited = new Promise<{ status: number | null; signal: NodeJS.Signals | null }>((resolve) => app.on("exit", (status, signal) => resolve({ status, signal })));
    const events = () => readCalls(h).map((c) => (c.event === "request" ? `request ${String(c.method)}` : c.event));
    try {
      const until = Date.now() + 40_000;
      while (!events().includes("request plugin.ui") && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
      expect(events(), output.slice(-4000)).toContain("request plugin.ui");
      await new Promise((r) => setTimeout(r, afterMs));
      const told = Date.now();
      if (linux) process.kill(-app.pid!, "SIGTERM"); else writeFileSync(ends, "now");
      const end = await Promise.race([exited, new Promise<undefined>((r) => setTimeout(() => r(undefined), 20_000))]);
      expect(end, `still running 20 s after the system's word\n${output.slice(-4000)}`).toBeDefined();
      // On Linux its helpers ended with it, so it ended itself on the spot (SIGKILL, by its own hand); a crash is another signal.
      expect(end, howItEnded({ ...end!, pid: app.pid!, began, home: h, all: output })).toEqual(linux ? { status: null, signal: "SIGKILL" } : { status: 0, signal: null });
      expect(output).not.toContain("GPU process isn't usable");
      console.log(`the app left ${Date.now() - told} ms after the system's word${when} (${/leaving: .*/.exec(output)?.[0] ?? "nothing was still going out"})`);
      expect(events()).not.toContain("request pair.quit");
      expect(events()).not.toContain("daemon-quit");
      // The next start draws as before: a drawing process that ended with the app is no sign of a broken one.
      expect(output).not.toContain("the next start draws in software");
    } finally {
      try { if (linux) process.kill(-app.pid!, "SIGKILL"); else if (app.exitCode === null) app.kill("SIGKILL"); } catch { /* already gone */ }
      try { process.kill(Number(readFileSync(join(h, "fake", "daemon.pid"), "utf8")), "SIGKILL"); } catch { /* already gone */ }
    }
  }, 90_000);

  test("the pair: a crashed daemon is started again, and the launcher's Quit stops both", async () => {
    const h = home();
    const e = env(h, "default");
    const netlog = join(h, "net.json");
    const began = Date.now();
    const app: ChildProcess = spawn(electron(), [root, "--moss-headless", `--log-net-log=${netlog}`], { env: e, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    app.stdout?.on("data", (d) => (output += d));
    app.stderr?.on("data", (d) => (output += d));
    const exited = new Promise<number | null>((resolve) => app.on("exit", (code) => resolve(code)));
    const until = async (check: () => boolean, ms: number, what: string) => {
      const end = Date.now() + ms;
      while (!check()) {
        if (Date.now() > end) throw new Error(`timed out: ${what}\n${output.slice(-4000)}`);
        await new Promise((r) => setTimeout(r, 200));
      }
    };
    const events = () => readCalls(h).map((c) => (c.event === "request" ? `request ${String(c.method)}` : c.event));
    const pidFile = join(h, "fake", "daemon.pid");
    try {
      await until(() => events().includes("request plugin.ui"), 40_000, "the app connected to the daemon it started");
      const first = Number(readFileSync(pidFile, "utf8"));
      process.kill(first, "SIGKILL");
      // No OS restarts the fake: the app starts it again after its 3 s wait.
      await until(() => events().filter((x) => x === "daemon-started").length >= 2, 30_000, "the app started the daemon again");
      await until(() => events().filter((x) => x === "request plugin.ui").length >= 2, 20_000, "the app reconnected and rebuilt from the daemon");
      const second = Number(readFileSync(pidFile, "utf8"));
      expect(second).not.toBe(first);
      // The launcher's Quit: a second instance with --quit.
      spawnSync(electron(), [root, "--moss-headless", "--quit"], { env: e, timeout: 30_000, killSignal: "SIGKILL" });
      const code = await Promise.race([exited, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 20_000))]);
      expect(code, code === 0 || code === "timeout" ? output.slice(-4000) : howItEnded({ status: code, signal: app.signalCode, pid: app.pid!, began, home: h, all: output })).toBe(0);
      await until(() => events().includes("daemon-quit"), 10_000, "the daemon stopped");
      expect(events().filter((x) => x === "autostart-start").length).toBe(2);
      // Nothing left the machine through the crash and the restart either.
      expectQuiet({ status: code as number | null, facts: undefined, output, all: output, home: h, netlog });
    } finally {
      if (app.exitCode === null) app.kill("SIGKILL");
      try {
        process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }, 120_000);
});
