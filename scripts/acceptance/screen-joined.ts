#!/usr/bin/env bun
// Watching and driving another environment's screen, all the halves joined on one Mac runner:
//
//   the card (screen-harness card, on the runner's screen: the wall clock as a code, a block a click flips)
//     -> moss-screen (the real capture, encoder and input)  -> engine Beta (an acceptance daemon, the helper named to it)
//     -> two moss-link sidecars on loopback                 -> engine Alpha (an acceptance daemon)
//     -> MOSS Code (the acceptance build, offscreen)        -> the Screen panel: its own decoder and canvas
//
// and back: a press and a key in the panel reach the card. What is printed (`[joined] <row>=<value>`) is what a try between two Macs would
// ask: the pictures a second, how old a picture is when the panel has drawn it, how long a press takes to show, and the panel's own numbers.
// It is red when a picture, a press or a key does not come through. Numbers are a runner's (no graphics card, a small display): a floor.
//
// Only on a GitHub-hosted runner: it captures the screen and presses on it.
//   bun scripts/acceptance/screen-joined.ts --helper <moss-screen> --harness <screen-harness> --link <moss-link> [--relay]
// With --relay the two links have only the product's default relay between them (a few megabytes go through it): the smaller video.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { TEST_KEYCHAIN_PASSWORD } from "../../packages/core/src/auth/login-keychain";
import { HARNESS_TOKEN_FILE } from "../../packages/core/src/platform/pair/run-files";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { MOSS_PROTOCOL_VERSION } from "../../packages/protocol/src/index";
import { Cdp } from "./cdp";
import { hello, type MossClient } from "./client";
import { startFakeAnthropic } from "./fake-anthropic";
import { sessionRowSelector } from "./ui-steps";

if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") {
  console.error("screen-joined: it captures and presses on the screen, so it runs on a GitHub-hosted runner only");
  process.exit(2);
}
const arg = (name: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  const v = at < 0 ? undefined : process.argv[at + 1];
  if (v === undefined || !existsSync(v)) { console.error(`screen-joined: --${name} <path> is missing or names no file`); process.exit(2); }
  return resolve(v);
};
const RELAY = process.argv.includes("--relay");
if (RELAY && process.env.GITHUB_ACTIONS !== "true") throw new Error("--relay sends pictures through a public relay: a runner only");
const HELPER = arg("helper"), HARNESS = arg("harness"), LINK = arg("link");
const REPO = resolve(import.meta.dir, "..", "..");
const DESKTOP = join(REPO, "apps", "desktop");
const root = mkdtempSync(join(realpathSync(tmpdir()), "sj-"));
// The link's own test switch leaves it no direct way; the engine hands its link no environment, so a wrapper sets it.
const link = RELAY ? join(root, "relay-link") : LINK;
if (RELAY) writeFileSync(link, `#!/bin/sh\nMOSS_LINK_TEST_NO_IP=1 exec ${JSON.stringify(LINK)} "$@"\n`, { mode: 0o700 });
const logs = process.env.JOINED_LOGS ?? join(root, "logs");
mkdirSync(logs, { recursive: true });

let failed = 0;
const row = (name: string, value: string | number | boolean): void => console.log(`[joined] ${name}=${value}`);
const check = (name: string, ok: boolean, detail = ""): void => { row(name, `${ok}${detail === "" ? "" : ` (${detail})`}`); if (!ok) failed++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined | false> | T | undefined | false, every = 250): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await Promise.resolve(probe()).catch(() => undefined);
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error(`${what}: not within ${Math.round(ms / 1000)} s`);
    await sleep(every);
  }
}
const spread = (all: number[]): string => {
  const s = [...all].sort((a, b) => a - b);
  const at = (q: number) => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? NaN);
  return s.length === 0 ? "none" : `p50=${at(0.5)} p95=${at(0.95)} max=${at(1)} n=${s.length}`;
};

// ---- the two engines ----

const service = `com.waifucave.moss.core.test.joined-${randomBytes(4).toString("hex")}`;
const dummyKey = `sk-ant-probe-dummy-${randomBytes(12).toString("hex")}`;
const children: { name: string; proc: ChildProcess }[] = [];
const keychains: string[] = [];
function start(name: string, cmd: string, args: string[], env: Record<string, string>): ChildProcess {
  const fd = openSync(join(logs, `${name}.log`), "a");
  const proc = spawn(cmd, args, { cwd: REPO, env, detached: true, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  children.push({ name, proc });
  return proc;
}
const logOf = (name: string): string => { try { return readFileSync(join(logs, `${name}.log`), "utf8"); } catch { return ""; } };

interface Engine { name: string; home: string; user: string; env: Record<string, string>; app: MossClient; words: string[][] }

async function engine(name: "Alpha" | "Beta", extra: Record<string, string>, settings: object): Promise<Engine> {
  const home = join(root, name, "home"), user = join(root, name, "user"), tmp = join(root, name, "tmp"), keychain = join(root, name, "k.keychain-db");
  for (const d of [home, user, tmp]) mkdirSync(d, { recursive: true, mode: 0o700 });
  spawnSync("security", ["create-keychain", "-p", TEST_KEYCHAIN_PASSWORD, keychain]);
  spawnSync("security", ["set-keychain-settings", keychain]);
  keychains.push(keychain);
  writeFileSync(join(home, "settings.json"), `${JSON.stringify({ schemaVersion: 1, ...settings })}\n`, { mode: 0o600 });
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: user, TMPDIR: tmp, LANG: "en_US.UTF-8", MOSS_HOME: home, MOSS_PROFILE: "dev",
    MOSS_KEYCHAIN_SERVICE: `${service}-${name.toLowerCase()}`, MOSS_TEST_KEYCHAIN: keychain,
  };
  const built = spawnSync(process.execPath, ["-e", `
    const { buildDevBundledPlugins } = await import(${JSON.stringify(join(REPO, "packages/core/src/registry/bundled-stage.ts"))});
    const { readdirSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sources = ${JSON.stringify(join(REPO, "plugins"))};
    const ids = readdirSync(sources).filter((id) => existsSync(join(sources, id, "moss.json"))).sort();
    await buildDevBundledPlugins({ sources, ids, mossHome: ${JSON.stringify(home)} });
  `], { cwd: REPO, env, encoding: "utf8", timeout: 600_000 });
  if (built.status !== 0) throw new Error(`${name}'s bundled plugins didn't build: ${built.stderr.slice(-300)}`);
  start(name, process.execPath, [join(REPO, "scripts", "acceptance", "daemon.ts")], {
    ...env, ...USAGE_INERT_ENV, MOSS_ACCEPTANCE_RUN_PID: String(process.pid), MOSS_ACCEPTANCE_USER_HOME: user, MOSS_ACCEPTANCE_LINK_BIN: link, ...(RELAY ? { MOSS_ACCEPTANCE_LINK_RELAY: "1" } : {}), MOSS_ACCEPTANCE_COMPUTER_NAME: name, ...extra,
  });
  const token = (f: string) => readFileSync(join(home, "run", f), "utf8").trim();
  await until(`${name}'s engine up`, 180_000, () => logOf(name).includes("[parts] the environment node, the browser and the agents are up") && existsSync(join(home, "run", HARNESS_TOKEN_FILE)));
  const socket = join(home, "run", "core.sock");
  const app = (await hello(socket, "app", token("app.token"), "moss-joined", MOSS_PROTOCOL_VERSION)).client;
  const terminal = (await hello(socket, "cli", token(HARNESS_TOKEN_FILE), "moss-joined-terminal", MOSS_PROTOCOL_VERSION)).client;
  const words: string[][] = [];
  terminal.onNotification((_m, params) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const ev = (p["event"] ?? p) as Record<string, unknown>;
    if (ev["type"] === "pairing_changed" && ev["step"] === "words" && Array.isArray(ev["words"])) words.push(ev["words"] as string[]);
  });
  await terminal.request("events.subscribe", { areas: ["devices"] });
  return { name, home, user, env, app, words };
}

type Card = { id: string; hash: string; kind: string; change?: string; options: { id: string; kind: string }[] };

/** As a person pairs in the apps: Alpha shows its code, Beta joins, the one card on Alpha is answered as its sealed frame answers it. */
async function pair(a: Engine, b: Engine): Promise<void> {
  const begun = await a.app.request<{ qr: string }>("device.pair.begin", {});
  await b.app.request("device.pair.join", { code: begun.qr });
  const words = await until("the four words on Alpha's terminal", 60_000, () => a.words[0]);
  const card = await until("Alpha's add card", 60_000, async () => (await a.app.request<{ cards: Card[] }>("card.list")).cards.find((k) => k.change === "device-add" && JSON.stringify(k).includes(words.join(" "))));
  await a.app.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: null }] });
  const frame = await a.app.request<{ channel: string }>("card.frame", { id: card.id });
  const said = await a.app.request<{ accepted: boolean; reason?: string }>("card.answer", { id: card.id, hash: card.hash, option: card.options.find((o) => o.kind === "approve")!.id, proof: { via: "sealed-frame", frame: frame.channel, input: "click", at: Date.now() } });
  await a.app.request("presence.report", { windows: [] });
  if (!said.accepted) throw new Error(`the pairing's yes was refused: ${said.reason ?? "no reason"}`);
  await until("Beta online on Alpha", 60_000, async () => (await a.app.request<{ computer: { state?: string } }>("computer.get", { name: "Beta" })).computer.state === "online");
}

// ---- the window ----

const J = JSON.stringify;
let cdp: Cdp;
async function docWith(selector: string): Promise<string | undefined> {
  for (const d of await cdp.documents()) if ((await cdp.evaluate(d.session, `document.querySelector(${J(selector)}) !== null`).catch(() => false)) === true) return d.session;
  return undefined;
}
async function press(what: string, selector: string, ms = 30_000): Promise<void> {
  await until(what, ms, async () => {
    for (const d of await cdp.documents()) {
      const at = await cdp.centerOf(d.session, selector).catch(() => undefined);
      if (at !== undefined) { await cdp.click(d.session, at.x, at.y); return true; }
    }
    return undefined;
  });
}
async function windowText(): Promise<string> {
  return (await cdp.documents()).map((d) => `${d.url.slice(0, 60)}: ${d.text.replace(/\s+/g, " ").slice(0, 600)}`).join("\n");
}

/** In the panel's page: each picture drawn on the panel's canvas is read for the card's clock and block the moment it is drawn, and each press
 *  is noted when the page gets it. The canvas is the panel's own; the reading is beside it, on a small one. */
const watchCanvas = (points: number): string => `(() => {
  const P = CanvasRenderingContext2D.prototype, real = P.drawImage;
  const small = new OffscreenCanvas(42, 1).getContext("2d", { willReadFrequently: true });
  const smallDraw = OffscreenCanvasRenderingContext2D.prototype.drawImage;
  const w = window.__joined = { pictures: [], presses: [], last: undefined, sizes: {} };
  const crc8 = (v) => { let c = 0; for (let s = 24; s >= 0; s -= 8) { c ^= (v >>> s) & 255; for (let i = 0; i < 8; i++) c = (c & 128) ? ((c << 1) ^ 7) & 255 : (c << 1) & 255; } return c; };
  P.drawImage = function (img, ...a) {
    const r = real.call(this, img, ...a);
    if (this.canvas.classList.contains("cl-screen__canvas")) {
      const now = Date.now(), width = img.displayWidth ?? img.width, height = img.displayHeight ?? img.height, k = width / ${points};
      w.sizes[width + "x" + height] = (w.sizes[width + "x" + height] ?? 0) + 1;
      small.imageSmoothingEnabled = false;
      smallDraw.call(small, img, 0, 0, 800 * k, 40 * k, 0, 0, 40, 1);
      smallDraw.call(small, img, 50 * k, 90 * k, 20 * k, 20 * k, 40, 0, 1, 1);
      const px = small.getImageData(0, 0, 41, 1).data;
      let v = 0, c = 0;
      for (let i = 0; i < 40; i++) { const on = px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2] > 381 ? 1 : 0; if (i < 32) v = ((v << 1) | on) >>> 0; else c = (c << 1) | on; }
      const good = crc8(v) === c, green = px[161] - px[160] > 60;
      w.pictures.push({ at: now, age: good ? ((now % 4294967296) - v + 4294967296) % 4294967296 : null, stamp: good ? v : null, green });
    }
    return r;
  };
  document.addEventListener("pointerdown", () => w.presses.push(Date.now()), true);
  return true;
})()`;

interface Seen { pictures: { at: number; age: number | null; stamp: number | null; green: boolean }[]; presses: number[]; sizes: Record<string, number> }
const take = async (session: string): Promise<Seen> => (await cdp.evaluate(session, `(() => { const w = window.__joined, out = { pictures: w.pictures, presses: w.presses, sizes: w.sizes }; w.pictures = []; w.presses = []; w.sizes = {}; return out; })()`)) as Seen;

function pictureRows(name: string, seen: Seen, seconds: number): { fps: number; read: number } {
  const stamps = new Set(seen.pictures.filter((p) => p.stamp !== null).map((p) => p.stamp));
  const fps = Math.round((stamps.size / seconds) * 10) / 10;
  row(`${name}_pictures_a_second`, fps);
  row(`${name}_picture_age_ms`, spread(seen.pictures.flatMap((p) => (p.age === null ? [] : [p.age]))));
  row(`${name}_sizes`, J(seen.sizes));
  row(`${name}_unreadable`, seen.pictures.filter((p) => p.stamp === null).length);
  return { fps, read: stamps.size };
}
const numbersOf = async (session: string): Promise<string> => String(await cdp.evaluate(session, `document.querySelector("[data-screen-numbers]")?.innerText.replace(/\\n+/g, " | ") ?? "(none)"`));

const noticeText = async (session: string): Promise<string> => String(await cdp.evaluate(session, `document.querySelector("[data-screen-notice]")?.innerText ?? "(no line)"`));
const noticeOf = async (session: string): Promise<string> => String(await cdp.evaluate(session, `document.querySelector("[data-relay-notice]")?.innerText ?? "(no notice)"`));

/** Counts what the panel hands to the speaker: the loudest sample, and how often the loud pieces cross zero (a tone's pitch). */
const HEAR = `(() => { const w = window.__heard = { pieces: 0, peak: 0, seconds: 0, signs: 0, swings: 0, holes: 0, first: undefined }; let low = false, quiet = 0;
  AudioBufferSourceNode.prototype.start = function () { const d = this.buffer.getChannelData(0); let peak = 0, signs = 0, swings = 0;
    // A swing goes from well below nothing to well above it: what a coder leaves in the silence at the tone's two ends changes its sign too, and is no swing.
    for (let i = 0; i < d.length; i++) { peak = Math.max(peak, Math.abs(d[i])); if (i > 0 && d[i - 1] < 0 && d[i] >= 0) signs++; if (d[i] < -0.05) low = true; else if (low && d[i] > 0.05) { low = false; swings++; } }
    w.pieces++; w.peak = Math.max(w.peak, peak);
    if (peak > 0.05) { w.first ??= performance.timeOrigin + performance.now(); w.seconds += this.buffer.duration; w.signs += signs; w.swings += swings; w.holes += quiet; quiet = 0; } else if (w.first !== undefined) quiet++; }; })()`;

/** A tone on the watched Mac, and what of it the panel gets. A runner without an output has none to capture, which is said and not judged. */
async function sound(page: string): Promise<void> {
  const file = join(root, "tone.wav"), rate = 48_000, seconds = 4, samples = new Int16Array(rate * seconds);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12_000);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + samples.byteLength, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(samples.byteLength, 40);
  writeFileSync(file, Buffer.concat([head, Buffer.from(samples.buffer)]));
  row("sound_button", String(await cdp.evaluate(page, `document.querySelector("[data-screen-sound]")?.getAttribute("data-screen-sound") ?? "none"`)));
  const at = Date.now();
  const played = spawnSync("/usr/bin/afplay", [file], { encoding: "utf8", timeout: 15_000 });
  await sleep(1_000);
  const heard = (await cdp.evaluate(page, "window.__heard")) as { pieces: number; peak: number; seconds: number; signs: number; swings: number; holes: number; first?: number };
  row("sound", J({ ...heard, first: heard.first === undefined ? "never" : `${Math.round(heard.first - at)} ms after the player was started` }));
  if (played.status !== 0) { row("sound_not_judged", `this runner plays nothing: ${played.stderr.trim().slice(0, 200)}`); return; }
  const pitch = heard.seconds > 0 ? heard.swings / heard.seconds : 0;
  check("a_tone_there_is_heard_here", heard.seconds > 3 && Math.abs(pitch - 440) < 15, `${heard.seconds.toFixed(2)} s at ${pitch.toFixed(0)} Hz`);
  await press("Mute", "[data-screen-sound=on]");
}

async function main(): Promise<void> {
  const fake = startFakeAnthropic({ key: dummyKey, writePath: join(root, "w.txt"), writeContent: "x\n" });
  const [alpha, beta] = await Promise.all([
    // Alpha has the helper too, as every installed Mac does: it puts on the clipboard there what is copied on Beta.
    engine("Alpha", { MOSS_ACCEPTANCE_SCREEN_HELPER: HELPER }, { providers: { anthropic: { baseUrl: fake.url } } }),
    engine("Beta", { MOSS_ACCEPTANCE_SCREEN_HELPER: HELPER }, {}),
  ]);
  row("engines_up", true);
  await pair(alpha, beta);
  check("paired_over_two_link_sidecars", true);
  const listed = await alpha.app.request<{ displays: { id: number; width: number; height: number; scale: number; main: boolean }[]; reason?: string; os?: string }>("screen.remote.displays", { computer: "Beta" });
  const display = listed.displays.find((d) => d.main) ?? listed.displays[0];
  check("beta_lists_a_display", display !== undefined, listed.reason ?? `${listed.os} ${display?.width}x${display?.height}@${display?.scale}`);
  if (display === undefined) return;

  // The app: MOSS Code offscreen on Alpha, with a session to put the panel beside.
  const seams = { front: join(root, "front"), appearance: join(root, "appearance") };
  writeFileSync(seams.front, "front");
  writeFileSync(seams.appearance, "light");
  const stub = join(root, "core-stub");
  writeFileSync(stub, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const pkgDir = dirname(createRequire(join(DESKTOP, "package.json")).resolve("electron/package.json"));
  const exe = join(pkgDir, "dist", readFileSync(join(pkgDir, "path.txt"), "utf8").trim());
  const port = 9300 + Math.floor(Math.random() * 500);
  start("app", exe, [DESKTOP, "--moss-headless", `--moss-capture=${join(root, "cap.png")}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], {
    ...alpha.env, MOSS_DAEMON_BIN: stub, MOSS_DEV_DEBUG: "1", MOSS_TEST_MAIN_FRONT_FILE: seams.front, MOSS_TEST_APPEARANCE_FILE: seams.appearance, MOSS_TEST_SEALED_PRESS: "1",
  });
  cdp = await until("the app's devtools", 90_000, () => Cdp.connect(port).catch(() => undefined), 500);
  try {
    await until("the window's shell", 120_000, () => docWith(".cl-window, .cl-sidebar, [data-moss-welcome-step]"));
    const auth = await until("plugin.auth.list served", 90_000, () => alpha.app.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: "moss/model-anthropic" }));
    await alpha.app.request("plugin.auth.signIn", { id: "moss/model-anthropic", index: auth.auth.find((a) => a.method === "api-key")!.index, key: dummyKey });
    if ((await until("the setup guide", 30_000, () => docWith("[data-moss-welcome=skip]")).catch(() => undefined)) !== undefined) await press("Skip for now", "[data-moss-welcome=skip]").catch(() => undefined);
    const work = join(alpha.user, "work", "app");
    mkdirSync(work, { recursive: true });
    const session = (await alpha.app.request<{ session: string }>("agent.start", { backend: "moss-code", computer: "Alpha", root: "home/Alpha/work/app", model: "anthropic/claude-opus-5-5", prompt: "Hello" }, 60_000)).session;
    for (const d of await cdp.documents()) await cdp.sessionRowCenter(d.session, session).catch(() => undefined);
    await press("the session's row", sessionRowSelector(session), 60_000);
    await press("the panel button", "button[data-panel-button]");
    await press("the Screen panel", "[data-panel-option$=\"#screen\"]");
    const page = await until("the panel's page", 20_000, () => docWith("[data-computer=Beta]"));
    row("panel_decodes_h264", String(await cdp.evaluate(page, `Promise.all(["avc1.42E028", "avc1.640028", "avc1.640033"].map((codec) => VideoDecoder.isConfigSupported({ codec, codedWidth: 1024, codedHeight: 768, optimizeForLatency: true }).then((r) => codec + ":" + r.supported, (e) => codec + ":" + e.message))).then((a) => a.join(" "))`)));
    await cdp.evaluate(page, watchCanvas(display.width));

    // The card goes up last: it is what is watched, in front, with the keyboard.
    const card = spawn(HARNESS, ["card"], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, SCREEN_RUNNER: "card" } });
    children.push({ name: "card", proc: card });
    let cardSaid = "";
    card.stdout!.on("data", (b: Buffer) => { cardSaid += b.toString(); });
    const cardCount = (what: string): number => Number([...cardSaid.matchAll(new RegExp(`${what}:(\\d+)`, "g"))].at(-1)?.[1] ?? 0);
    await until("the card on the screen", 20_000, () => cardSaid.includes("card_up=true"));

    // Watch: live from the first second, and no press reaches the card before the person takes over.
    await press("Beta in the picker", "[data-computer=Beta]");
    await until("the first picture", 30_000, () => docWith("[data-screen-view][data-phase=live]"));
    await sleep(500);
    await take(page);
    await sleep(6_000);
    const seen = await take(page), watchedSizes = seen.sizes;
    const watched = pictureRows("watch", seen, 6);
    row("watch_panel_says", await numbersOf(page));
    if (RELAY) check("watch_is_the_smaller_video", Object.keys(watchedSizes).every((s) => Number(s.split("x")[0]) <= 1280) && /Through a relay/.test(await numbersOf(page)), await noticeOf(page));
    check("watch_shows_video", watched.fps >= (RELAY ? 2 : 5), `${watched.fps} a second`);

    // Take over: the same view, and the person's presses; the sound comes with it. What the panel would play is looked at and not played: the two
    // environments are one Mac here, and it would hear itself.
    await cdp.evaluate(page, HEAR);
    await press("Take over", "[data-screen-take]");
    await sleep(1_500);
    await sound(page);
    await take(page);
    await sleep(15_000);
    const video = pictureRows("control", await take(page), 15);
    check("control_shows_video", video.fps >= (RELAY ? 2 : 5), `${video.fps} a second`);

    // Each press's two halves: to the card (its own clock when the click came), and from there to the picture that shows it.
    const presses: number[] = [], inward: number[] = [], outward: number[] = [];
    // Several presses a second for as long as a person would work: one that doesn't show is looked into, never let go by.
    const PRESSES = RELAY ? 20 : 120;
    // What the block looked like last, from any picture: the first picture after a press may already show the change.
    let shown: boolean | undefined, firstLookMissed = 0;
    const block = async () => (await cdp.evaluate(page, `(() => { const r = document.querySelector("[data-screen-view]").getBoundingClientRect(); return { x: r.left + r.width * ${60 / display.width}, y: r.top + r.height * ${100 / display.height} }; })()`)) as { x: number; y: number };
    for (let i = 0; i < PRESSES; i++) {
      const before = await take(page);
      const was = before.pictures.at(-1)?.green;
      shown = was ?? shown;
      const at = await block();
      await cdp.click(page, at.x, at.y);
      await sleep((RELAY ? 1_500 : 600) + (i % 5) * 37);
      const after = await take(page);
      // One not seen yet is waited for, so a late picture is told from one that never comes.
      const changed = (): boolean => after.pictures.some((p) => p.green !== (shown ?? after.pictures[0]?.green) && p.at >= (after.presses[0] ?? Infinity));
      for (let more = 0; more < 24 && !changed(); more++) { await sleep(100); after.pictures.push(...(await take(page)).pictures); }
      const from = shown ?? after.pictures[0]?.green;
      const flip = after.pictures.find((p) => p.green !== from && p.at >= (after.presses[0] ?? Infinity));
      const old = was ?? after.pictures[0]?.green;
      if (flip !== undefined && !after.pictures.some((p) => p.green !== old && p.at >= (after.presses[0] ?? Infinity))) firstLookMissed++;
      shown = after.pictures.at(-1)?.green ?? shown;
      if (flip === undefined) { row("press_unseen", J({ i, from, presses: after.presses.length, waited: Math.round(Date.now() - (after.presses[0] ?? 0)), pictures: after.pictures.map((p) => [Math.round(p.at - (after.presses[0] ?? 0)), p.green]).slice(-12), clicked: Math.round(cardCount("click_at") - (after.presses[0] ?? 0)) })); continue; }
      presses.push(flip.at - after.presses[0]!);
      const landed = cardCount("click_at");
      if (landed >= after.presses[0]! && landed <= flip.at) { inward.push(landed - after.presses[0]!); outward.push(flip.at - landed); }
    }
    row("press_to_picture_ms", spread(presses));
    row("presses_seen_later_than_half_a_second", presses.filter((ms) => ms > 500).map(Math.round).join(" ") || "none");
    row("press_to_card_ms", spread(inward));
    row("card_to_picture_ms", spread(outward));
    row("card_clicks", cardCount("clicks"));
    check("every_press_reached_the_card", cardCount("clicks") === PRESSES, `${cardCount("clicks")} of ${PRESSES}`);
    row("presses_seen_that_the_earlier_look_missed", firstLookMissed);
    check("presses_seen_in_the_panel", presses.length === PRESSES, `${presses.length} of ${PRESSES}`);

    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65 }, page);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65 }, page);
    check("a_key_reached_the_card", await until("the key at the card", 5_000, () => cardCount("keys") > 0).catch(() => false));
    // The pointer is drawn as large as on that screen (macOS's own shapes are 22 to 48 points on a side), in points of the display.
    const pointer = (await cdp.evaluate(page, `(() => { const c = document.querySelector("[data-screen-cursor]")?.getBoundingClientRect(), v = document.querySelector("[data-screen-view]").getBoundingClientRect(), k = ${display.width} / v.width; return c ? { width: Math.round(c.width * k), height: Math.round(c.height * k) } : undefined; })()`)) as { width: number; height: number } | undefined;
    check("the_pointer_has_its_own_size", pointer !== undefined && pointer.width >= 8 && pointer.width <= 64 && pointer.height >= 8 && pointer.height <= 64, pointer === undefined ? "not drawn" : `${pointer.width} by ${pointer.height} points`);
    // Copy and paste, both ways. The two environments are one Mac here and so have one clipboard (the runner's): each way is told by what is on it and by both logs.
    if (process.env.GITHUB_ACTIONS === "true") {
      const clipboard = (): string => spawnSync("/usr/bin/pbpaste", [], { encoding: "utf8", env: { ...process.env, LANG: "en_US.UTF-8" } }).stdout;
      const pasted = `pasted from the panel, žlutý 🐎 ${Date.now()}`;
      await cdp.evaluate(page, `(() => { const d = new DataTransfer(); d.setData("text/plain", ${J(pasted)}); document.querySelector("[data-screen-keys]").dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true })); })()`);
      check("a_paste_is_on_the_clipboard_there", await until("the paste", 8_000, () => clipboard() === pasted).catch(() => false), clipboard().slice(0, 80));
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "b", code: "KeyB", windowsVirtualKeyCode: 66 }, page);
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "b", code: "KeyB", windowsVirtualKeyCode: 66 }, page);
      spawnSync("/usr/bin/pbcopy", [], { input: "copied there ".repeat(4_000), env: { ...process.env, LANG: "en_US.UTF-8" } });
      // macOS may ask a person before a program reads the clipboard, and nobody is at a runner to answer: then the panel says that it isn't here yet.
      const came = (): boolean => /text copied here, 52000 bytes/.test(logOf("Beta")) && /text copied there, 52000 bytes/.test(logOf("Alpha"));
      let told = "";
      await until("the copy", 5_000, async () => { told = await noticeText(page); return came() || told.includes("isn't here yet"); }).catch(() => false);
      row("a_copy_there", came() ? "came here" : told);
      check("a_copy_there_comes_here_or_is_waited_for", came() || told.includes("isn't here yet"), told);
    }
    await sleep(1_500);
    const said = await numbersOf(page);
    row("control_panel_says", said);
    check("panel_says_the_delay", / ms · /.test(said));

    await press("Stop watching", "[data-screen-stop]");
    await until("the watch ended on Beta", 10_000, () => /\[screen\] watch sc_\S+ ended/.test(logOf("Beta")));
    for (const name of ["Alpha", "Beta"]) for (const line of logOf(name).split("\n").filter((l) => /\[screen\]/.test(l))) row(`log_${name}`, line.slice(line.indexOf("[screen]") + 9));
    check("both_logs_say_what_was_seen", /\[screen\] remote screen .* ms from input to picture/.test(logOf("Alpha")) && /\[screen\] watch .* ms from input to picture/.test(logOf("Beta")));
  } catch (e) {
    row("window_text", (await windowText().catch(() => "(unread)")).slice(0, 4000));
    const main = cdp.mainPage();
    row("console", J(cdp.console.filter((c) => /error|exception/.test(c.level)).slice(-8).map((c) => c.text.slice(0, 300))));
    void main;
    throw e;
  } finally {
    cdp.close();
    fake.close();
  }
}

async function cleanup(): Promise<void> {
  for (const c of [...children].reverse()) { try { process.kill(c.name === "card" ? c.proc.pid! : -c.proc.pid!, "SIGTERM"); } catch { /* gone */ } }
  await sleep(2_000);
  for (const c of children) { try { process.kill(c.name === "card" ? c.proc.pid! : -c.proc.pid!, "SIGKILL"); } catch { /* gone */ } }
  for (const k of keychains) spawnSync("security", ["delete-keychain", k], { stdio: "ignore" });
  rmSync(root, { recursive: true, force: true });
}

main().catch((e) => {
  failed++;
  row("error", e instanceof Error ? e.message : String(e));
  for (const name of ["Alpha", "Beta", "app"]) console.log(`--- ${name}'s last lines\n${logOf(name).split("\n").slice(-25).map((l) => l.slice(0, 300)).join("\n")}`);
}).finally(() => void cleanup().then(() => { row("result", failed === 0 ? "pass" : "fail"); process.exit(failed === 0 ? 0 : 1); }));
