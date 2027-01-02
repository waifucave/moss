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
// With --page the same two engines and links carry a page instead of a screen: a coding session that runs on Beta, a dev server it has there, and MOSS Code's browser
// panel on Alpha, which finds the server, opens its page in Beta's browser and shows its live picture; a press and typing in the picture reach the page itself.
// With --sessions they carry sessions: one begun on Beta stands in the list of MOSS Code's window on Alpha, its conversation comes when it is opened, a message
// typed there is answered on Beta, and the cards of its steps are shown in that window: pressed there the step runs on Beta, answered on Beta they go, and with
// Beta away the card says so. The person talks with it aloud from there too, and with Beta away the talk says so and ends. Before that, a bot: it runs on the main environment of the two, and its card is shown and pressed in MOSS's window on the other one.
// A chat moves through the window with its files. Once Beta is off, another goes on here in a copy with only its words.
// With --relay the two links have only the product's default relay between them (a few megabytes go through it): the smaller video.
import { personName } from "./person";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { TEST_KEYCHAIN_PASSWORD } from "../../packages/core/src/auth/login-keychain";
import { chatFolderOf } from "../../packages/core/src/bots/staged-files";
import { HARNESS_TOKEN_FILE } from "../../packages/core/src/platform/pair/run-files";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { MOSS_PROTOCOL_VERSION } from "../../packages/protocol/src/index";
import { Cdp } from "./cdp";
import { hello, type MossClient } from "./client";
import { startFakeAnthropic } from "./fake-anthropic";
import { MossWindow } from "./moss-step";
import { sessionRowSelector } from "./ui-steps";
import { remoteOutput } from "./remote-output";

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
const RELAY = process.argv.includes("--relay"), PAGE = process.argv.includes("--page"), SESSIONS = process.argv.includes("--sessions"), LOOKS = process.argv.includes("--looks");
const OUTPUT = process.argv.includes("--output");
// `--video h264|h264-high|hevc`: only that video is watched and measured, as a window whose decoder takes no better one, to compare them on one Mac.
const VIDEO = process.argv.includes("--video") ? process.argv[process.argv.indexOf("--video") + 1] : undefined;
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
/** What a kept log must not hold: this run's key, its programs' tokens, the pairing's code. All of it is made for the run and ends with it. */
const secrets = new Set<string>();
const logOf = (name: string): string => { try { return readFileSync(join(logs, `${name}.log`), "utf8"); } catch { return ""; } };

interface Engine { name: string; home: string; user: string; env: Record<string, string>; app: MossClient; words: string[][]; /** Its engine's process, which leads a group of its own: its link and what it runs are in it. */ proc: ChildProcess; /** Starts it again on the same home, once it ended. */ again(): Promise<void> }

async function engine(name: "Alpha" | "Beta", extra: Record<string, string>, settings: object): Promise<Engine> {
  const user = join(root, name, personName()), tmp = join(root, name, "tmp"), keychain = join(root, name, "k.keychain-db");
  // Chats have their folders beside MOSS's home, inside the person's.
  const home = SESSIONS && !OUTPUT ? join(user, ".moss") : join(root, name, `${personName()} home`);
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
  const run = (): ChildProcess => start(name, process.execPath, [join(REPO, "scripts", "acceptance", "daemon.ts")], {
    ...env, ...USAGE_INERT_ENV, MOSS_ACCEPTANCE_RUN_PID: String(process.pid), MOSS_ACCEPTANCE_USER_HOME: user, MOSS_ACCEPTANCE_LINK_BIN: link, ...(RELAY ? { MOSS_ACCEPTANCE_LINK_RELAY: "1" } : {}), MOSS_ACCEPTANCE_COMPUTER_NAME: name, ...extra,
  });
  const token = (f: string) => { const t = readFileSync(join(home, "run", f), "utf8").trim(); if (t !== "") secrets.add(t); return t; };
  const ups = (): number => logOf(name).split("[parts] the environment node, the browser and the agents are up").length - 1;
  const up = async (before: number): Promise<void> => { await until(`${name}'s engine up`, 180_000, () => ups() > before && existsSync(join(home, "run", HARNESS_TOKEN_FILE))); };
  const proc = run();
  await up(0);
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
  const e: Engine = {
    name, home, user, env, app, words, proc,
    again: async () => {
      const before = ups(), was = children.findIndex((c) => c.proc === e.proc);
      if (was >= 0) children.splice(was, 1);
      e.proc = run();
      await up(before);
      token(HARNESS_TOKEN_FILE);
      e.app = (await hello(socket, "app", token("app.token"), "moss-joined", MOSS_PROTOCOL_VERSION)).client;
    },
  };
  return e;
}

type Card = { id: string; hash: string; kind: string; change?: string; options: { id: string; kind: string }[] };

/** A card's yes, as its sealed frame gives it. */
async function yes(e: Engine, card: Card): Promise<void> {
  await e.app.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: null }] });
  const frame = await e.app.request<{ channel: string }>("card.frame", { id: card.id });
  const said = await e.app.request<{ accepted: boolean; reason?: string }>("card.answer", { id: card.id, hash: card.hash, option: card.options.find((o) => o.kind === "approve")!.id, proof: { via: "sealed-frame", frame: frame.channel, input: "click", at: Date.now() } });
  await e.app.request("presence.report", { windows: [] });
  if (!said.accepted) throw new Error(`the yes to a ${card.kind} card was refused: ${said.reason ?? "no reason"}`);
}

/** As a person pairs in the apps: Alpha shows its code, Beta joins, the one card on Alpha is answered as its sealed frame answers it. */
async function pair(a: Engine, b: Engine): Promise<void> {
  const begun = await a.app.request<{ qr: string }>("device.pair.begin", {});
  secrets.add(begun.qr);
  await b.app.request("device.pair.join", { code: begun.qr });
  const words = await until("the four words on Alpha's terminal", 60_000, () => a.words[0]);
  secrets.add(words.join(" "));
  const card = await until("Alpha's add card", 60_000, async () => (await a.app.request<{ cards: Card[] }>("card.list")).cards.find((k) => k.change === "device-add" && JSON.stringify(k).includes(words.join(" "))));
  await yes(a, card);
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
 *  is noted when the page gets it. The canvas is the panel's own; the reading is beside it, on a small one. How long the window's decoder had each
 *  picture is read too, from the moment the panel hands it over to the moment it is drawn: a rate alone doesn't say whether the runner was slow. */
const watchCanvas = (points: number): string => `(() => {
  const P = CanvasRenderingContext2D.prototype, real = P.drawImage;
  const small = new OffscreenCanvas(42, 1).getContext("2d", { willReadFrequently: true });
  const smallDraw = OffscreenCanvasRenderingContext2D.prototype.drawImage;
  const w = window.__joined = { pictures: [], presses: [], last: undefined, sizes: {}, unread: false, given: [], drawn: [], configured: [] };
  const D = window.VideoDecoder?.prototype, decode = D?.decode, handed = new Map();
  const configure = D?.configure;
  if (D) D.configure = function (c) { w.configured.push(Date.now()); w.codec = c.codec; return configure.call(this, c); };
  if (D) D.decode = function (chunk) { w.given.push([Date.now(), chunk.timestamp, chunk.byteLength, chunk.type]); handed.set(chunk.timestamp, performance.now()); return decode.call(this, chunk); };
  const crc8 = (v) => { let c = 0; for (let s = 24; s >= 0; s -= 8) { c ^= (v >>> s) & 255; for (let i = 0; i < 8; i++) c = (c & 128) ? ((c << 1) ^ 7) & 255 : (c << 1) & 255; } return c; };
  P.drawImage = function (img, ...a) {
    const r = real.call(this, img, ...a);
    if (this.canvas.classList.contains("cl-screen__canvas")) w.drawn.push([Date.now(), img.timestamp]);
    if (this.canvas.classList.contains("cl-screen__canvas") && !w.unread) {
      const now = Date.now(), given = handed.get(img.timestamp), decoder = given === undefined ? null : performance.now() - given, width = img.displayWidth ?? img.width, height = img.displayHeight ?? img.height, k = width / ${points};
      for (const ts of handed.keys()) if (ts <= img.timestamp) handed.delete(ts);
      w.sizes[width + "x" + height] = (w.sizes[width + "x" + height] ?? 0) + 1;
      small.imageSmoothingEnabled = false;
      smallDraw.call(small, img, 0, 0, 800 * k, 40 * k, 0, 0, 40, 1);
      smallDraw.call(small, img, 50 * k, 90 * k, 20 * k, 20 * k, 40, 0, 1, 1);
      const px = small.getImageData(0, 0, 41, 1).data;
      let v = 0, c = 0;
      for (let i = 0; i < 40; i++) { const on = px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2] > 381 ? 1 : 0; if (i < 32) v = ((v << 1) | on) >>> 0; else c = (c << 1) | on; }
      const good = crc8(v) === c, green = px[161] - px[160] > 60;
      w.pictures.push({ at: now, age: good ? ((now % 4294967296) - v + 4294967296) % 4294967296 : null, stamp: good ? v : null, green, decoder });
    }
    return r;
  };
  document.addEventListener("pointerdown", () => w.presses.push(Date.now()), true);
  return true;
})()`;

interface Seen { pictures: { at: number; age: number | null; stamp: number | null; green: boolean; decoder: number | null }[]; presses: number[]; sizes: Record<string, number> }
const take = async (session: string): Promise<Seen> => (await cdp.evaluate(session, `(() => { const w = window.__joined, out = { pictures: w.pictures, presses: w.presses, sizes: w.sizes }; w.pictures = []; w.presses = []; w.sizes = {}; return out; })()`)) as Seen;

function pictureRows(name: string, seen: Seen, seconds: number): { fps: number; read: number; decoder: string } {
  const stamps = new Set(seen.pictures.filter((p) => p.stamp !== null).map((p) => p.stamp));
  const fps = Math.round((stamps.size / seconds) * 10) / 10;
  row(`${name}_pictures_a_second`, fps);
  row(`${name}_picture_age_ms`, spread(seen.pictures.flatMap((p) => (p.age === null ? [] : [p.age]))));
  const decoder = spread(seen.pictures.flatMap((p) => (p.decoder === null ? [] : [p.decoder])));
  row(`${name}_decoder_ms_a_picture`, decoder);
  row(`${name}_longest_without_a_picture_ms`, seen.pictures.slice(1).reduce((most, p, i) => Math.max(most, p.at - seen.pictures[i]!.at), 0));
  row(`${name}_sizes`, J(seen.sizes));
  row(`${name}_unreadable`, seen.pictures.filter((p) => p.stamp === null).length);
  return { fps, read: stamps.size, decoder };
}
/** What each program on this Mac has used of the processor so far, in seconds, by its process. One that runs a script is named by the script's file and
 *  nothing else of its words; one that an engine or the app started, with who started it. */
function used(roots: Record<string, string>): Map<string, { name: string; seconds: number }> {
  const all = spawnSync("ps", ["-axo", "pid=,ppid=,time=,command="], { encoding: "utf8" }).stdout.split("\n").flatMap((l) => { const m = /^\s*(\d+)\s+(\d+)\s+(?:(\d+):)?(\d+):([\d.]+)\s+(.*)$/.exec(l); return m === null ? [] : [m]; });
  const parent = new Map(all.map((m) => [m[1]!, m[2]!]));
  const under = (pid: string): string => { for (let at: string | undefined = parent.get(pid), n = 0; at !== undefined && n < 20; at = parent.get(at), n++) if (roots[at] !== undefined) return `${roots[at]}'s `; return ""; };
  return new Map(all.map((m) => {
    const program = /^\/.*\/([^/]+)\.app\/Contents\/MacOS\//.exec(m[6]!)?.[1] ?? basename(m[6]!.split(" ")[0]!), script = /\s(?:[^\s]*\/)?([\w.-]+\.(?:ts|js|mjs))(?=\s|$)/.exec(m[6]!)?.[1];
    return [m[1]!, { name: roots[m[1]!] ?? `${under(m[1]!)}${program}${script === undefined ? "" : ` ${script}`}`, seconds: Number(m[3] ?? 0) * 3600 + Number(m[4]) * 60 + Number(m[5]) }];
  }));
}
/** Who used it since `before`, the most first: a slow picture on a busy runner is told from one of ours. */
const busiest = (before: ReturnType<typeof used>, roots: Record<string, string>): string => [...used(roots)]
  .map(([pid, p]) => ({ name: p.name, seconds: p.seconds - (before.get(pid)?.seconds ?? 0) })).filter((p) => p.seconds >= 0.05)
  .sort((x, y) => y.seconds - x.seconds).slice(0, 12).map((p) => `${p.name} ${p.seconds.toFixed(1)}`).join(", ");
const numbersOf = async (session: string): Promise<string> => String(await cdp.evaluate(session, `document.querySelector("[data-screen-numbers]")?.innerText.replace(/\\n+/g, " | ") ?? "(none)"`));

const noticeText = async (session: string): Promise<string> => String(await cdp.evaluate(session, `document.querySelector("[data-screen-notice]")?.innerText ?? "(no line)"`));
const noticeOf = async (session: string): Promise<string> => String(await cdp.evaluate(session, `document.querySelector("[data-relay-notice]")?.innerText ?? "(no notice)"`));

/** Counts what the panel hands to the speaker: the loudest sample, and how often the loud pieces cross zero (a tone's pitch). */
const HEAR = `(() => { const w = window.__heard = { pieces: 0, peak: 0, seconds: 0, signs: 0, swings: 0, holes: 0, first: undefined, came: [], played: [], out: [], stood: [] }; let low = false, quiet = 0, context;
  // Each packet as the panel gets it: when, the watched Mac's own stamp, and the player's clock then. Where a piece was lost shows in which of them has the hole.
  const decode = AudioDecoder.prototype.decode, make = BaseAudioContext.prototype.createBuffer;
  BaseAudioContext.prototype.createBuffer = function (...a) { context = this; return make.apply(this, a); };
  // (The panel lets go of each piece the moment the decoder gave it, played or not. Its decoder is open by now.)
  const now = () => performance.timeOrigin + performance.now(), close = AudioData.prototype.close;
  AudioData.prototype.close = function () { w.out.push(now()); return close.call(this); };
  let tick = now(); setInterval(() => { const t = now(); if (t - tick > 80) w.stood.push([t, t - tick]); tick = t; }, 20);
  AudioDecoder.prototype.decode = function (chunk) { w.came.push([performance.timeOrigin + performance.now(), chunk.timestamp / 1000, context?.currentTime ?? null]); return decode.call(this, chunk); };
  AudioBufferSourceNode.prototype.start = function () { const d = this.buffer.getChannelData(0); let peak = 0, signs = 0, swings = 0;
    // A swing goes from well below nothing to well above it: what a coder leaves in the silence at the tone's two ends changes its sign too, and is no swing.
    for (let i = 0; i < d.length; i++) { peak = Math.max(peak, Math.abs(d[i])); if (i > 0 && d[i - 1] < 0 && d[i] >= 0) signs++; if (d[i] < -0.05) low = true; else if (low && d[i] > 0.05) { low = false; swings++; } }
    w.pieces++; w.played.push(performance.timeOrigin + performance.now()); w.peak = Math.max(w.peak, peak);
    if (peak > 0.05) { w.first ??= performance.timeOrigin + performance.now(); w.seconds += this.buffer.duration; w.signs += signs; w.swings += swings; w.holes += quiet; quiet = 0; } else if (w.first !== undefined) quiet++; }; })()`;

/** The plugins each engine started since `from`: a new home asks every plugin once what it has, and that work stands beside what is watched. */
const startedSince = (engines: Engine[], from: number): string => engines.map((e) => {
  const lines = ["daemon.log.1", "daemon.log"].flatMap((f) => { try { return readFileSync(join(e.home, "logs", f), "utf8").split("\n"); } catch { return []; } });
  const at = lines.flatMap((l) => { const m = /^(\S+) .*\[plugin-host\] (\S+) is running$/.exec(l), t = m === null ? NaN : Date.parse(m[1]!) - from; return t >= 0 ? [`${m![2]!} ${(t / 1000).toFixed(1)}`] : []; });
  return `${e.name}: ${at.join(", ") || "none"}`;
}).join(" | ");

/** Where sound was lost: on the watched Mac (a hole in the packets' own stamps), on the way (a stretch with none, and how many came at once after it), or
 *  here (came and not played, or a player's clock that stood). Times from when the tone was started. */
function soundWay({ came, played, out, stood }: { came: [number, number, number | null][]; played: number[]; out: number[]; stood: [number, number][] }, at: number): void {
  const steps = came.slice(1).map((c, i) => ({ at: Math.round(c[0] - at), way: c[0] - came[i]![0], stamp: c[1] - came[i]![1], clock: c[2] === null || came[i]![2] === null ? undefined : (c[2] - came[i]![2]!) * 1000 }));
  const said = (xs: typeof steps, ms: (s: (typeof steps)[number]) => number) => xs.map((s) => `${Math.round(ms(s))} ms at ${s.at}`).join(", ") || "none";
  row("sound_holes_in_the_capture", said(steps.filter((s) => s.stamp > 45), (s) => s.stamp));
  row("sound_waits_on_the_way", said(steps.filter((s) => s.way > 100), (s) => s.way));
  row("sound_player_clock_stood", said(steps.filter((s) => s.clock !== undefined && s.way - s.clock > 60), (s) => s.way - s.clock!));
  row("sound_page_stood", stood.map(([t, ms]) => `${Math.round(ms)} ms at ${Math.round(t - at)}`).join(", ") || "none");
  const half = (ts: number[]) => { const n = new Map<number, number>(); for (const t of ts) { const k = Math.floor((t - at) / 500); n.set(k, (n.get(k) ?? 0) + 1); } return [...n].sort((a, b) => a[0] - b[0]).filter(([k]) => k >= 0).map(([k, c]) => `${k / 2}s:${c}`).join(" "); };
  row("sound_packets_came", half(came.map((c) => c[0])));
  row("sound_packets_decoded", half(out));
  row("sound_packets_played", half(played));
  // The player's clock: seconds of its own in each second of ours. Below 1 it has no time to play what comes.
  const ticks = came.filter((c) => c[2] !== null), rate = new Map<number, [number, number, number, number]>();
  for (const c of ticks) { const k = Math.floor((c[0] - at) / 500), r = rate.get(k); if (r === undefined) rate.set(k, [c[0], c[2]!, c[0], c[2]!]); else { r[2] = c[0]; r[3] = c[2]!; } }
  row("sound_player_clock_speed", [...rate].filter(([k, r]) => k >= 0 && r[2] - r[0] > 100).map(([k, r]) => `${k / 2}s:${(((r[3] - r[1]) * 1000) / (r[2] - r[0])).toFixed(2)}`).join(" "));
}

/** A tone on the watched Mac, and what of it the panel gets. A runner without an output has none to capture, which is said and not judged. */
async function sound(page: string, engines: Engine[]): Promise<void> {
  const file = join(root, "tone.wav"), rate = 48_000, seconds = 4, samples = new Int16Array(rate * seconds);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12_000);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + samples.byteLength, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(samples.byteLength, 40);
  writeFileSync(file, Buffer.concat([head, Buffer.from(samples.buffer)]));
  row("sound_button", String(await cdp.evaluate(page, `document.querySelector("[data-screen-sound]")?.getAttribute("data-screen-sound") ?? "none"`)));
  // The pictures drawn meanwhile are not read (nobody looks at those readings, see the caller): reading them back held the panel's page for a tenth to a
  // fifth of a second at a time, and the sound's decoder with it. In one run 192 of 251 pieces were played with it and 248 without.
  await cdp.evaluate(page, "window.__joined.unread = true");
  const roots = { [String(process.pid)]: "this script", ...Object.fromEntries(children.map((c) => [String(c.proc.pid), c.name])) }, before = used(roots), at = Date.now();
  const played = spawnSync("/usr/bin/afplay", [file], { encoding: "utf8", timeout: 15_000 });
  await sleep(1_000);
  await cdp.evaluate(page, "window.__joined.unread = false");
  const heard = (await cdp.evaluate(page, "window.__heard")) as { pieces: number; peak: number; seconds: number; signs: number; swings: number; holes: number; first?: number; came: [number, number, number | null][]; played: number[]; out: number[]; stood: [number, number][] };
  soundWay(heard, at);
  row("sound_plugins_started", startedSince(engines, at));
  row("sound_processor_seconds", `${busiest(before, roots)} (${cpus().length} cores)`);
  row("sound", J({ ...heard, came: heard.came.length, played: heard.played.length, out: heard.out.length, stood: heard.stood.length, first: heard.first === undefined ? "never" : `${Math.round(heard.first - at)} ms after the player was started` }));
  if (played.status !== 0) { row("sound_not_judged", `this runner plays nothing: ${played.stderr.trim().slice(0, 200)}`); return; }
  const pitch = heard.seconds > 0 ? heard.swings / heard.seconds : 0;
  check("a_tone_there_is_heard_here", heard.seconds > 3 && Math.abs(pitch - 440) < 15, `${heard.seconds.toFixed(2)} s at ${pitch.toFixed(0)} Hz`);
  await press("whose sound is heard", "[data-screen-sound=on]");
  await press("no sound", "[data-menu-item=none]");
}

/** MOSS Code offscreen on an engine; its DevTools port. */
function startApp(name: string, on: Engine, extra: Record<string, string> = {}): number {
  const seams = { front: join(root, `${name}-front`), appearance: join(root, `${name}-appearance`) };
  writeFileSync(seams.front, "front");
  writeFileSync(seams.appearance, "light");
  const stub = join(root, "core-stub");
  writeFileSync(stub, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const pkgDir = dirname(createRequire(join(DESKTOP, "package.json")).resolve("electron/package.json"));
  const exe = join(pkgDir, "dist", readFileSync(join(pkgDir, "path.txt"), "utf8").trim());
  const port = 9300 + Math.floor(Math.random() * 500);
  start(name, exe, [DESKTOP, "--moss-headless", `--moss-capture=${join(root, `${name}.png`)}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], {
    ...on.env, MOSS_DAEMON_BIN: stub, MOSS_DEV_DEBUG: "1", MOSS_TEST_MAIN_FRONT_FILE: seams.front, MOSS_TEST_APPEARANCE_FILE: seams.appearance, MOSS_TEST_SEALED_PRESS: "1", ...extra,
  });
  return port;
}

/** What the page a dev server on Beta serves says of itself: where it was pressed, in its own points, and what stands in its field. */
interface PageSaid { loads: string[]; presses: { x: number; y: number }[]; typed: string }
const PAGE_HTML = `<!doctype html><title>The app on Beta</title><style>body{margin:0;background:#fff}input{position:absolute;left:600px;top:380px;width:300px;height:60px;font-size:30px}</style>
<input id=t><script>addEventListener("mousedown",(e)=>fetch("/pressed?x="+e.clientX+"&y="+e.clientY));t.oninput=()=>fetch("/typed?"+encodeURIComponent(t.value))</script>`;

/** What an environment lists: its sessions, and the environments it knows with their links. */
async function listed(e: Engine): Promise<string> {
  const why = (err: unknown): string => `not answered: ${err instanceof Error ? err.message.slice(0, 120) : "?"}`;
  const sessions = await e.app.request<{ sessions: { id: string; kind: string; computer?: string; status?: string }[] }>("session.list", {}).then((r) => r.sessions.map((s) => `${s.id} (${s.kind} on ${s.computer ?? "?"}, ${s.status ?? "?"})`), why);
  const computers = await e.app.request<{ computers: { name: string; link?: string; state?: string }[] }>("computer.list", {}).then((r) => r.computers.map((c) => `${c.name} (link ${c.link ?? "?"}, ${c.state ?? "?"})`), why);
  return J({ sessions, computers });
}

/** The run's model on an engine. */
async function signIn(e: Engine): Promise<void> {
  const auth = await until("plugin.auth.list served", 90_000, () => e.app.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: "moss/model-anthropic" }));
  await e.app.request("plugin.auth.signIn", { id: "moss/model-anthropic", index: auth.auth.find((a) => a.method === "api-key")!.index, key: dummyKey });
}

/** A bot's card in MOSS's window on the environment that doesn't run the bots (`--sessions`). */
async function botCardRows(both: Engine[]): Promise<void> {
  // Each ran them alone before the pairing; without an account the one that let go names nobody, so what counts is that exactly one runs them.
  const runs = async (e: Engine): Promise<string> => { const { heldBy, state } = (await e.app.request<{ lease: { heldBy?: { kind: string } | null; state?: string } }>("main.get", {})).lease; return heldBy?.kind ?? `nobody (${state ?? "?"})`; };
  let said: string[] = [];
  const [main, other] = await until("exactly one of the two to run the bots", 90_000, async () => {
    said = await Promise.all(both.map(runs));
    const at = said.indexOf("self");
    return at >= 0 && said[1 - at] !== "self" ? [both[at]!, both[1 - at]!] as const : undefined;
  }).catch((e: unknown) => { row("bots_run_by", J(said)); throw e; });
  row("bots_run_on", main.name);
  await signIn(main);
  await main.app.request("computer.setLevel", { name: main.name, level: "ask" });
  type Bot = { id: string; mainSession: string };
  const bots = async (e: Engine): Promise<Bot[]> => (await e.app.request<{ bots: Bot[] }>("bot.records", {})).bots;
  const bot = await until("a bot on both", 90_000, async () => { const there = await bots(other); return (await bots(main)).find((b) => there.some((t) => t.id === b.id)); });
  await main.app.request("bot.edit", { id: bot.id, patch: { model: "anthropic/claude-opus-5-5" } });

  const mossDir = join(REPO, "apps", "moss"), pkgDir = dirname(createRequire(join(mossDir, "package.json")).resolve("electron/package.json"));
  const front = join(root, "moss-front");
  writeFileSync(front, "front");
  const port = 9900 + Math.floor(Math.random() * 90);
  start("moss", join(pkgDir, "dist", readFileSync(join(pkgDir, "path.txt"), "utf8").trim()), [mossDir, "--mute-audio", "--moss-headless", `--remote-debugging-port=${port}`], {
    ...other.env, MOSS_USER_DATA: join(root, "moss-user-data"), MOSS_TEST_DEBUG: "1", MOSS_TEST_ANSWER_KEY: join(root, "moss-answer-key"), MOSS_TEST_MAIN_FRONT_FILE: front,
  });
  const window = await until("MOSS's devtools", 90_000, () => Cdp.connect(port).catch(() => undefined), 500);
  try {
    const why = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 600);
    const w = new MossWindow({ until, fail: (d) => { throw new Error(d); }, readLog: (p) => { try { return readFileSync(p, "utf8"); } catch { return ""; } }, why, logs }, window, join(logs, "moss.log"));
    await w.waitFor("the bot's row in MOSS's list", `!!document.querySelector(${J(`[data-bot-row="${bot.id}"]`)})`, 90_000);
    await w.click(`[data-bot-row=${J(bot.id)}]`);
    await other.app.request("session.send", { id: bot.mainSession, message: { text: `ACCEPTANCE-CALLS ${J([{ tool: "Bash", input: { command: "touch from-the-bot.txt", description: "Create a file" } }])}`, clientMessageId: randomBytes(8).toString("hex") } }, 30_000);
    const cards = async (e: Engine): Promise<(Card & { bot?: string })[]> => (await e.app.request<{ cards: (Card & { bot?: string })[] }>("card.list")).cards.filter((c) => c.bot === bot.id);
    const card = await until("the bot's card where it runs", 90_000, async () => (await cards(main))[0]);
    check("a_bots_card_is_on_the_other_environment_too", await until("the card there", 30_000, async () => (await cards(other)).some((c) => c.id === card.id)).then(() => true, () => false));
    // A bot doesn't stop at its card: it goes on, and its command runs once the yes comes. The file it makes says that it ran: what the bot is told of it
    // stands nowhere in the conversation.
    const talk = async (): Promise<string> => J((await main.app.request<{ events: unknown[] }>("session.history", { id: bot.mainSession, limit: 100 })).events);
    const made = join(main.home, "scratch", bot.id, "from-the-bot.txt"), ran = (): boolean => existsSync(made);
    check("nothing_ran_before_the_answer", !ran());
    check("pressed_in_its_window_there", await w.pressApprove(card.id).then((said) => said === "accepted", (e) => { row("moss_press", why(e)); return false; }));
    check("the_bots_card_is_closed_on_both", await until("no card of the bot left", 30_000, async () => (await cards(main)).concat(await cards(other)).every((c) => c.id !== card.id)).then(() => true, () => false));
    check("the_bots_command_ran_where_it_runs", await until("the file the command makes", 60_000, ran).then(() => true, async () => { row("bots_talk", (await talk()).slice(-4000)); return false; }));

    // A routine of the bot's, whose file lies where the bots run: shown and started in the window of the other environment.
    const folder = join(main.home, "routines", bot.id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "the-tide.md"), "---\nid: r_thetide1\nname: \"The tide\"\ntriggers:\n  - schedule: \"every 24h\"\n---\nACCEPTANCE-TAG-THETIDE\n");
    await until("the routine read where it lies", 30_000, async () => (await main.app.request<{ routines: { id: string }[] }>("routine.list", { bot: bot.id })).routines.some((r) => r.id === "r_thetide1"));
    await w.click('button[aria-label="Open the sidebar"]');
    await w.waitFor("the strip on the right", `document.querySelector(".side")?.inert === false`, 20_000);
    await w.click('.side__rail button[aria-label="Routines"]');
    const tide = '.side [data-routine="r_thetide1"]';
    check("a_bots_routine_is_shown_on_the_other_environment", await w.waitFor<string>("the routine's row", `document.querySelector(${J(tide)})?.textContent ?? null`, 30_000).then((t) => t.includes(`on ${main.name}`), (e) => { row("moss_routine", why(e)); return false; }));
    await w.click(`${tide} [data-routine-edit]`, "Edit");
    await w.waitFor("its form", `!!document.querySelector(${J(`${tide} [data-routine-run]`)}) || null`, 20_000);
    await w.click(`${tide} [data-routine-run]`, "Run now");
    check("run_now_pressed_there_runs_it_where_it_lies", await until("its run", 60_000, async () => (await main.app.request<{ runs: unknown[] }>("routine.runs", { id: "r_thetide1" })).runs.length > 0).then(() => true, () => false));
  } catch (e) {
    row("moss_window", (await window.documents().then((d) => d.map((x) => `${x.url.slice(0, 50)}: ${x.text.replace(/\s+/g, " ").slice(0, 500)}`).join("\n"), () => "(unread)")).slice(0, 3000));
    for (const l of logOf("moss").split("\n").slice(-15)) row("log_moss", l.slice(0, 300));
    throw e;
  } finally { window.close(); }
}

/** A start on Beta, pressed on Alpha, with Beta's engine ended in the middle of it and started again (`--sessions`): once with the worktree made and no
 *  session yet, once with the session made and its answer lost. Each time it is one session, with its words once, in one worktree. */
async function startRows(alpha: Engine, beta: Engine): Promise<void> {
  await signIn(beta);
  const work = join(beta.user, "work", "boat"), trees = join(beta.user, "MOSS", "worktrees", "boat"), hold = join(root, "hold"), held = join(root, "held");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "oar.txt"), "one\n");
  for (const a of [["init", "-q", "-b", "main"], ["add", "oar.txt"], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first"]]) if (spawnSync("git", a, { cwd: work, env: { PATH: process.env.PATH ?? "", HOME: beta.user } }).status !== 0) throw new Error(`git ${a[0]} failed in the boat's folder`);
  // The repository's own hook, which git runs when a worktree is whole: while `hold` is there the start stands still at that point.
  writeFileSync(join(work, ".git", "hooks", "post-checkout"), `#!/bin/sh\n[ -f '${hold}' ] || exit 0\ntouch '${held}'\nwhile [ -f '${hold}' ]; do sleep 0.1; done\n`, { mode: 0o755 });
  const boats = async (): Promise<{ id: string; root?: string }[]> => (await beta.app.request<{ sessions: { id: string; kind: string; root?: string }[] }>("session.list", {})).sessions.filter((s) => s.root?.includes("/MOSS/worktrees/boat/") === true);
  const said = async (id: string, words: string): Promise<number> => (await beta.app.request<{ events: { type: string; text?: string }[] }>("session.history", { id, limit: 100 })).events.filter((x) => x.type === "user_message" && x.text === words).length;
  for (const [at, words] of [["with_only_its_worktree_made", "ACCEPTANCE-TAG-HALFWAY"], ["with_its_answer_lost", "ACCEPTANCE-TAG-UNHEARD"]] as const) {
    const before = new Set((await boats()).map((s) => s.id)), had = existsSync(trees) ? readdirSync(trees).length : 0;
    rmSync(held, { force: true });
    writeFileSync(hold, "");
    const going = alpha.app.request<{ session: string; note?: string }>("agent.start", { backend: "moss-code", computer: "Beta", root: "home/Beta/work/boat", worktree: {}, model: "anthropic/claude-opus-5-5", prompt: words }, 5 * 60_000).then((r) => r, (e: unknown) => (e instanceof Error ? e.message : String(e)));
    await until("the worktree made on Beta", 60_000, () => existsSync(held));
    if (at === "with_its_answer_lost") {
      // Its link stands still, so what Beta says from now on is never heard; then the start goes on there.
      const link = spawnSync("ps", ["-axo", "pid=,pgid=,command="], { encoding: "utf8" }).stdout.split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m !== null && Number(m[2]) === beta.proc.pid && m[3]!.includes("moss-link")).map((m) => Number(m![1]));
      if (link.length === 0) throw new Error("Beta's link program wasn't found");
      for (const pid of link) process.kill(pid, "SIGSTOP");
      rmSync(hold);
      await until("the session made on Beta", 60_000, async () => { const made = (await boats()).find((s) => !before.has(s.id)); return made !== undefined && await said(made.id, words) === 1; });
    }
    const ended = new Promise<void>((done) => beta.proc.once("exit", () => done()));
    process.kill(-beta.proc.pid!, "SIGKILL");
    await ended;
    rmSync(hold, { force: true });
    await beta.again();
    const got = await going, made = (await boats()).filter((s) => !before.has(s.id));
    const one = typeof got === "object" && made.length === 1 && made[0]!.id === got.session;
    check(`a_start_whose_engine_ended_${at}_is_one_session`, one, J({ got, made }).slice(0, 400));
    check(`and_${at}_there_is_one_worktree`, readdirSync(trees).length === had + 1, `${readdirSync(trees).length - had} new`);
    check(`and_${at}_its_words_are_said_once`, one && await until("the words", 30_000, async () => await said(made[0]!.id, words) === 1).then(() => true, () => false));
  }
  await until("Beta online on Alpha again", 60_000, async () => (await alpha.app.request<{ computer: { state?: string } }>("computer.get", { name: "Beta" })).computer.state === "online");
}

/** Bring a chat here through the window. Leave another one on Beta for when it goes away. */
async function chatRows(alpha: Engine, beta: Engine, say: (text: string) => Promise<void>, pressWords: (what: string, selector: string, words: string) => Promise<void>): Promise<() => Promise<void>> {
  type Chat = { id: string; computer: string; status: string; chat?: object };
  const chats = async (e: Engine) => (await e.app.request<{ sessions: Chat[] }>("session.list", { kinds: ["coding"] })).sessions.filter((s) => s.chat !== undefined);
  const list = (e: Engine, id: string) => readFileSync(join(chatFolderOf(e.home, id), "list.txt"), "utf8");
  const begin = async (item: string) => {
    const prompt = `ACCEPTANCE-CALL Bash ${J({ command: `printf '${item}' > list.txt && cat list.txt`, description: "Write the list" })}`;
    const { session: id } = await beta.app.request<{ session: string }>("agent.start", { backend: "moss-code", computer: "Beta", chat: true, model: "anthropic/claude-opus-5-5", prompt }, 60_000);
    await until(`the list with ${item} on Beta`, 90_000, async () => list(beta, id) === item && (await chats(beta)).some((s) => s.id === id && s.status === "idle"));
    return id;
  };
  // Switching sides can itself open the last chat. Wait for the selected row and its own words, even then.
  const side = async (name: "Chats" | "Code") => {
    const button = `.cl-sidebar__switch-option[aria-label^=${name}]`;
    if (!await docWith(`${button}[aria-pressed=true]`)) await press(name, `${button}[aria-pressed=false]`);
    await until(`the ${name} side`, 30_000, () => docWith(`${button}[aria-pressed=true]`));
  };
  const shows = async (selector: string, ...words: string[]) => {
    for (const d of await cdp.documents()) {
      const shown = await cdp.evaluate(d.session, `[...document.querySelectorAll(${J(selector)})].some(n => n.getClientRects().length && ${J(words)}.every(w => n.innerText.includes(w)))`).catch(() => false);
      if (shown === true) return true;
    }
    return false;
  };
  const current = (id: string) => docWith(`${sessionRowSelector(id)}[aria-current=page]`);
  const conversation = ".cl-conv__viewport", line = ".cl-move__here", main = ".cl-move .cl-answer[data-main]:enabled";
  const open = async (id: string, item: string) => {
    await side("Chats");
    if (!await current(id)) await press(`the chat with ${item}`, sessionRowSelector(id), 60_000);
    await until(`the answer about ${item}`, 30_000, async () => await current(id) !== undefined && await shows(conversation, item, "ACCEPTANCE-DONE"));
  };
  const kept = await begin("flour"), moved = await begin("eggs");
  await open(kept, "flour");
  await until("the conversation kept on Alpha", 30_000, async () => (await alpha.app.request<{ session: { listed?: boolean } }>("session.get", { id: kept })).session.listed !== true);
  await open(moved, "eggs");
  check("the_chat_names_beta_and_offers_to_move_here", await until("the line over the box", 30_000, () => shows(line, "This chat runs on Beta.", "Move here")).then(() => true, () => false));
  await pressWords("Move here", ".cl-move__here .cl-move__button:enabled", "Move here");
  await until("the size and destination", 60_000, () => shows(".cl-move", "The whole chat goes to Alpha, with every file in its folder.", "free there"));
  check("the_chat_is_still_on_beta_before_confirmation", !existsSync(chatFolderOf(alpha.home, moved)) && list(beta, moved) === "eggs");
  await pressWords("Move to Alpha", main, "Move to Alpha");
  await until("the end of the move", 120_000, () => shows(".cl-move", "It is on Alpha now."));
  await pressWords("Open the chat", main, "Open the chat");
  await until("the same chat on Alpha", 30_000, async () => await current(moved) !== undefined && !await docWith(".cl-move, .cl-move__here") && (await chats(alpha)).some((s) => s.id === moved && s.computer === "Alpha"));
  check("the_chat_came_with_its_file", list(alpha, moved) === "eggs");
  await say(`ACCEPTANCE-CALL Bash ${J({ command: "printf ' and milk' >> list.txt", description: "Add to the list" })}`);
  check("it_works_on_here_in_its_folder", await until("the change on Alpha", 90_000, () => list(alpha, moved) === "eggs and milk").then(() => true, () => false));
  check("betas_list_is_unchanged", list(beta, moved) === "eggs");
  await side("Code");

  return async () => {
    await open(kept, "flour");
    check("beta_off_the_chat_says_what_a_copy_lacks", await until("what the copy lacks", 60_000, () => shows(line, "Beta is off. A copy here has what was said, without the files: they are on Beta and stay there.")).then(() => true, () => false));
    const before = new Set((await chats(alpha)).map((s) => s.id));
    await pressWords("Go on here with a copy", ".cl-move__here .cl-move__button:enabled", "Go on here with a copy");
    const copy = await until("a new chat on Alpha", 60_000, async () => (await chats(alpha)).find((s) => s.computer === "Alpha" && !before.has(s.id))?.id);
    await until("the copy open", 30_000, async () => await current(copy) !== undefined && !await docWith(line));
    check("the_copy_keeps_the_words", await until("the old exchange in the copy", 30_000, () => shows(conversation, "flour", "ACCEPTANCE-DONE")).then(() => true, () => false));
    check("the_copy_starts_empty_and_the_file_stays_on_beta", readdirSync(chatFolderOf(alpha.home, copy)).length === 0 && list(beta, kept) === "flour");
    await say("ACCEPTANCE-TAG-ONTHECOPY");
    check("the_copy_is_answered_here", await until("the answer in the copy", 90_000, () => shows(conversation, "ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-ONTHECOPY")).then(() => true, () => false));
  };
}

/** Beta's sessions and their cards in the window on Alpha (`--sessions`). */
async function sessionRows(alpha: Engine, beta: Engine): Promise<void> {
  await signIn(beta);
  const work = join(beta.user, "work", "app");
  mkdirSync(work, { recursive: true });
  // (A repository, for what the session changes in it.)
  writeFileSync(join(work, "tide.txt"), "low\n");
  for (const a of [["init", "-q", "-b", "main"], ["add", "tide.txt"], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first"]]) if (spawnSync("git", a, { cwd: work, env: { PATH: process.env.PATH ?? "", HOME: beta.user } }).status !== 0) throw new Error(`git ${a[0]} failed in the session's folder`);
  // Begun on Beta itself: nobody on Alpha asked for it.
  const session = (await beta.app.request<{ session: string }>("agent.start", { backend: "moss-code", computer: "Beta", root: "home/Beta/work/app", model: "anthropic/claude-opus-5-5", prompt: "ACCEPTANCE-TAG-BEGUNONBETA" }, 60_000)).session;
  await beta.app.request("session.setLevel", { id: session, level: "ask" });
  row("session", session);
  const cardsOf = async (e: Engine): Promise<Card[]> => (await e.app.request<{ cards: (Card & { session?: string })[] }>("card.list")).cards.filter((c) => c.session === session);
  /** The sealed buttons of a card in the window, and the middle of the one that allows this once. */
  const allow = async (card: string): Promise<{ doc: string; x: number; y: number } | undefined> => {
    for (const d of await cdp.documents()) {
      if (!d.url.startsWith(`moss-sealed://card/${encodeURIComponent(card)}/`)) continue;
      const at = await cdp.centerOf(d.session, ".seal-button[data-kind=approve]:not([data-remember])").catch(() => undefined);
      if (at !== undefined) return { doc: d.session, ...at };
    }
    return undefined;
  };
  const says = async (words: string): Promise<boolean> => {
    for (const d of await cdp.documents()) if ((await cdp.evaluate(d.session, `(document.body?.innerText ?? "").includes(${J(words)})`).catch(() => false)) === true) return true;
    return false;
  };
  const say = async (text: string): Promise<void> => {
    await press("the message box", ".cl-composer textarea");
    const box = await until("the message box's page", 10_000, () => docWith(".cl-composer textarea"));
    await cdp.send("Input.insertText", { text }, box);
    for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, box);
  };
  /** For a row of words that is red: what the window shows and what each engine holds of the conversation. */
  const held = async (): Promise<void> => {
    row("window_text", (await windowText()).slice(0, 3000));
    for (const e of [alpha, beta]) row(`talk_on_${e.name}`, J((await e.app.request<{ events: { seq: number; type: string; text?: string }[] }>("session.history", { id: session, limit: 100 })).events.map((x) => [x.seq, x.type, ...(x.text === undefined ? [] : [x.text.slice(0, 80)])])).slice(0, 3000));
  };
  const rests = (): Promise<unknown> => until("the session to rest on Beta", 60_000, async () => (await beta.app.request<{ session: { status?: string } }>("session.get", { id: session })).session.status === "idle");
  /** Asks, in the window on Alpha, for one command on Beta; its card as Beta raised it. */
  const ask = async (file: string, first = ""): Promise<string> => {
    await rests();
    await say(`ACCEPTANCE-CALLS ${J([{ tool: "Bash", input: { command: `${first}touch ${file}`, description: `Create ${file}` } }])}`);
    return (await until(`Beta's card for ${file}`, 90_000, async () => (await cardsOf(beta))[0])).id;
  };

  const port = startApp("app", alpha);
  cdp = await until("the app's devtools", 90_000, () => Cdp.connect(port).catch(() => undefined), 500);
  try {
    await until("the window's shell", 120_000, () => docWith(".cl-window, .cl-sidebar, [data-moss-welcome-step]"));
    await signIn(alpha);
    if ((await until("the setup guide", 30_000, () => docWith("[data-moss-welcome=skip]")).catch(() => undefined)) !== undefined) await press("Skip for now", "[data-moss-welcome=skip]").catch(() => undefined);
    const there = await until("the session on Alpha", 60_000, async () => (await alpha.app.request<{ session: { computer: string } }>("session.get", { id: session })).session);
    check("begun_on_beta_it_is_listed_on_alpha", there.computer === "Beta", there.computer);
    // Its words are only on Beta until it is opened: the search window finds them by asking there.
    await rests();
    await press("Search", ".cl-sidebar__actions li:nth-child(2) button");
    const field = await until("the search field", 20_000, () => docWith(".cl-search__field"));
    await cdp.send("Input.insertText", { text: "REPLY-OK BEGUNONBETA" }, field);
    const hit = async (): Promise<boolean> => (await cdp.evaluate(field, `[...document.querySelectorAll(".cl-search__row[data-said]")].some((r) => r.textContent.includes("BEGUNONBETA"))`)) === true;
    check("words_said_on_beta_are_found_here", await until("the words found", 30_000, hit).then(() => true, async () => { row("search_says", J(await alpha.app.request("session.search", { query: "REPLY-OK BEGUNONBETA" })).slice(0, 1500)); return false; }));
    for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, field);
    for (const d of await cdp.documents()) await cdp.sessionRowCenter(d.session, session).catch(() => undefined);
    await press("the session's row", sessionRowSelector(session), 60_000);
    check("its_conversation_comes_when_it_is_opened", await until("the words from Beta", 30_000, () => says("ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-BEGUNONBETA")).then(() => true, () => held().then(() => false)));
    if (OUTPUT) return await remoteOutput({
      cdp, until, press, check, rests,
      inspect: async () => {
        for (const e of [alpha, beta]) {
          const v = (await e.app.request<{ session: { waiting?: { tasks: number }; listed?: boolean } }>("session.get", { id: session })).session;
          const t = await e.app.request<{ tasks: { step?: string; output?: boolean; state: string }[] }>("session.tasks", { id: session });
          const events = (await e.app.request<{ events: { type: string; callId?: string; isError?: boolean }[] }>("session.history", { id: session, limit: 50 })).events;
          row(e.name + "_commands", J({ count: v.waiting?.tasks ?? 0, listed: v.listed === true,
            tasks: t.tasks.map((x) => [x.state, x.output === true, !!x.step && events.some((y) => y.callId === x.step)]),
            events: events.slice(-10).map((x) => [x.type, x.isError === true]) }));
        }
      },
      approve: async () => {
        const card = await until("Beta's permission card", 60_000, async () => (await cardsOf(beta))[0]);
        await until("Allow once in Alpha's window", 45_000, () => allow(card.id));
        await sleep(1_500);
        const at = await until("Allow once", 20_000, () => allow(card.id));
        await cdp.click(at.doc, at.x, at.y);
      },
      disconnect: () => { process.kill(-beta.proc.pid!, "SIGTERM"); },
      offline: async () => (await alpha.app.request<{ computer: { state: string } }>("computer.get", { name: "Beta" })).computer.state !== "online",
    });
    await rests();
    await say("ACCEPTANCE-TAG-SAIDONALPHA");
    check("a_message_typed_here_is_answered_from_beta", await until("the answer", 60_000, () => says("ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-SAIDONALPHA")).then(() => true, () => held().then(() => false)));

    // Talked with from here: the microphone, the voice and the talk are Alpha's, what is said goes to Beta as typed words do, and its answer sounds here. The
    // stand-in of the talk's own row (fixtures/acceptance-voice) hears a test build's generated clip; nothing opens a device.
    const VOICE = "acceptance-voice", WAVE = ".cl-composer .cl-voice-wave", HEARD = "Say hello to the talk";
    const line = async (): Promise<string> => { let all = ""; for (const d of await cdp.documents()) all += String(await cdp.evaluate(d.session, `[...document.querySelectorAll(".cl-talk")].map((e) => e.innerText.replace(/\\s+/g, " ")).join(" / ")`).catch(() => "")); return all; };
    const talks = async (e: Engine): Promise<{ session: string; environment: string }[]> => (await e.app.request<{ talks: { session: string; environment: string }[] }>("talk.list", {})).talks;
    const spoken = async (): Promise<unknown[]> => (await beta.app.request<{ events: { type: string; text?: string; spoken?: unknown }[] }>("session.history", { id: session, limit: 100 })).events.filter((x) => x.type === "user_message" && x.text === HEARD && x.spoken !== undefined);
    const played = async (): Promise<number> => { let n = 0; for (const d of await cdp.documents()) n = Math.max(n, Number(await cdp.evaluate(d.session, "document.documentElement.dataset.voiceTalkPlayed ?? 0").catch(() => 0))); return n; };
    const talkRed = async (): Promise<false> => { row("talk_line", await line()); await held(); for (const e of ["Alpha", "Beta", "app"]) for (const l of logOf(e).split("\n").filter((x) => /talk/i.test(x)).slice(-12)) row(`log_${e}`, l.slice(0, 300)); return false; };
    const installed = await alpha.app.request<{ id: string }>("plugin.install", { source: { from: "folder", path: join(REPO, "scripts", "acceptance", "fixtures", VOICE) } }, 60_000);
    await yes(alpha, await until("the voice's OK card", 60_000, async () => (await alpha.app.request<{ cards: (Card & { pluginId?: string })[] }>("card.list")).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === installed.id)));
    await until("the voice running", 60_000, async () => (await alpha.app.request<{ plugin: { state: string } }>("plugin.get", { id: VOICE })).plugin.state === "running");
    await alpha.app.request("plugin.settings.set", { id: "moss/voice", key: "conversation", value: `${VOICE}#stand-in#stand-in` });
    await alpha.app.request("talk.allow", { on: true });
    await rests();
    await press("the wave", WAVE);
    check("a_talk_opens_here_with_the_session_on_beta", await until("the talk listening", 30_000, async () => (await line()).includes("Listening") && (await talks(alpha)).some((t) => t.session === session && t.environment === "Beta")).then(() => true, talkRed), J(await talks(alpha)));
    check("beta_holds_no_talk_of_its_own", (await talks(beta)).length === 0);
    await press("Microphone off", '.cl-talk [aria-label="Microphone off"]');
    await sleep(700);
    await press("Microphone on", '.cl-talk [aria-label="Microphone on"]');
    check("what_is_said_here_reaches_the_session_on_beta", await until("the spoken message on Beta", 60_000, async () => (await spoken()).length > 0).then(() => true, talkRed));
    check("its_answer_sounds_here", await until("the answer's sound", 60_000, async () => (await played()) > 0).then(() => true, talkRed));
    await press("End", ".cl-talk .cl-talk__press");
    check("end_ends_it", await until("no talk open", 10_000, async () => (await talks(alpha)).length === 0).then(() => true, talkRed));

    // Pressed here: Beta takes the answer, its step runs there, and the card goes on both.
    const first = await ask("first.txt");
    check("its_card_is_shown_here", await until("the card's buttons in the window", 45_000, () => allow(first)).then(() => true, () => false), J((await cardsOf(alpha)).map((c) => c.id === first)));
    // (Drawn for a moment first, as it is when a person has read it.)
    await sleep(1_500);
    const at = await until("Allow once", 20_000, () => allow(first));
    await cdp.click(at.doc, at.x, at.y);
    check("pressed_here_the_step_runs_on_beta", await until("the file on Beta", 60_000, () => existsSync(join(work, "first.txt"))).then(() => true, () => false), (/sealed: (?:answer|core)[^\n]*/g.exec(logOf("app"))?.[0] ?? "no press").slice(0, 160));
    check("it_is_closed_on_both", await until("no card left", 20_000, async () => (await cardsOf(alpha)).length + (await cardsOf(beta)).length === 0).then(() => true, () => false));

    // Answered on Beta: it goes here too, and nothing ran.
    const second = await ask("second.txt");
    await until("the second card's buttons in the window", 45_000, () => allow(second));
    const card = (await cardsOf(beta)).find((c) => c.id === second)!;
    await beta.app.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: null }] });
    const frame = await beta.app.request<{ channel: string }>("card.frame", { id: second });
    const said = await beta.app.request<{ accepted: boolean; reason?: string }>("card.answer", { id: second, hash: card.hash, option: card.options.find((o) => o.kind === "deny")!.id, proof: { via: "sealed-frame", frame: frame.channel, input: "click", at: Date.now() } });
    await beta.app.request("presence.report", { windows: [] });
    check("answered_on_beta_it_goes_here_too", said.accepted && await until("the card gone here", 20_000, async () => (await cardsOf(alpha)).length === 0 && (await allow(second)) === undefined).then(() => true, () => false), said.reason ?? "");
    check("denied_there_nothing_ran", !existsSync(join(work, "second.txt")));

    // Stop pressed here while a command runs there: the command ends on Beta, and what came after it never runs. (An act on a session, by the one door.)
    const long = await ask("after-stop.txt", "echo on > running.txt && perl -e 'sleep 45' && ");
    await until("the long command's buttons in the window", 45_000, () => allow(long));
    await sleep(1_500);
    const go = await until("Allow once", 20_000, () => allow(long));
    await cdp.click(go.doc, go.x, go.y);
    await until("the command to run on Beta", 60_000, () => existsSync(join(work, "running.txt")));
    await press("Stop", ".cl-composer__stop");
    check("stop_pressed_here_ends_it_on_beta", await rests().then(() => true, () => false));
    await sleep(50_000);
    check("and_nothing_after_it_ran", !existsSync(join(work, "after-stop.txt")));

    // What changed in its folder there, in the panel here.
    writeFileSync(join(work, "tide.txt"), "high\n");
    if ((await docWith("button.cl-panel-toggle[aria-label=Changes]")) === undefined) await press("the panel button", "button.cl-panel-toggle[aria-label=Panel][aria-pressed=true]").catch(() => undefined);
    await press("Changes", "button.cl-panel-toggle[aria-label=Changes]");
    check("its_folders_changes_on_beta_are_shown_here", await until("the changed file in the panel", 30_000, async () => { for (const d of await cdp.documents()) if ((await cdp.evaluate(d.session, `[...document.querySelectorAll("[class^='cl-diff-file']")].some((n) => n.textContent.includes("tide.txt"))`).catch(() => false)) === true) return true; return undefined; }).then(() => true, async () => { row("diff_says", J(await alpha.app.request("session.diff", { id: session })).slice(0, 1500)); return false; }));

    // A coding routine whose folder is on Beta: listed on the page here, and run there by a press here.
    const tide = (await beta.app.request<{ routine: { id: string } }>("coderoutines.create", { computer: "Beta", name: "The tide watch", schedule: "every 24h", instructions: "ACCEPTANCE-TAG-TIDEWATCH", backend: "moss-code", model: "anthropic/claude-opus-5-5", root: "home/Beta/work/app" })).routine;
    /** Presses what carries these words, among the elements `selector` finds. */
    const pressWords = async (what: string, selector: string, words: string): Promise<void> => {
      await until(what, 30_000, async () => { for (const d of await cdp.documents()) if ((await cdp.evaluate(d.session, `(() => { document.querySelectorAll("[data-joined-press]").forEach((n) => n.removeAttribute("data-joined-press")); const n = [...document.querySelectorAll(${J(selector)})].find((x) => x.textContent.trim().startsWith(${J(words)})); n?.setAttribute("data-joined-press", ""); return n !== undefined; })()`).catch(() => false)) === true) return true; return undefined; });
      await press(what, "[data-joined-press]");
    };
    await pressWords("Routines in the side bar", ".cl-sidebar__action", "Routines");
    check("a_coding_routine_on_beta_is_listed_here", await until("the routine's row", 30_000, async () => { for (const d of await cdp.documents()) if ((await cdp.evaluate(d.session, `[...document.querySelectorAll(".cv-routine")].some((n) => n.textContent.includes("The tide watch") && n.textContent.includes("Beta"))`).catch(() => false)) === true) return true; return undefined; }).then(() => true, async () => { row("routines_say", J(await alpha.app.request("coderoutines.list", {})).slice(0, 1500)); return false; }));
    await press("the routine's menu", ".cv-routine .cv-start__icon[aria-haspopup=menu]");
    await pressWords("Run now", "[role^=menuitem]", "Run now");
    check("run_now_pressed_here_runs_it_on_beta", await until("its run on Beta", 60_000, async () => (await beta.app.request<{ runs: { outcome: string }[] }>("coderoutines.get", { computer: "Beta", id: tide.id })).runs.some((x) => x.outcome === "done")).then(() => true, () => false));

    // A project whose main agent is on Beta, with a session of Beta's put into it from here: its card here says how it stands, a press opens its
    // main conversation, and the person's words typed here reach its session there.
    const { project } = await beta.app.request<{ project: string }>("projects.create", { name: "The harbour", goal: "Draw the harbour", backend: "moss-code", model: "anthropic/claude-opus-5-5", computer: "Beta", root: "home/Beta/work/app" }, 60_000);
    const member = (await beta.app.request<{ session: string }>("agent.start", { backend: "moss-code", computer: "Beta", root: "home/Beta/work/app", model: "anthropic/claude-opus-5-5", prompt: "ACCEPTANCE-TAG-HARBOURWORK" }, 60_000)).session;
    await until("both listed on Alpha", 60_000, async () => { for (const id of [project, member]) await alpha.app.request("session.get", { id }); return true; });
    await alpha.app.request("projects.moveSession", { session: member, project });
    check("put_into_a_project_from_here_it_is_in_it_on_beta", (await beta.app.request<{ session: { project?: { id: string } } }>("session.get", { id: member })).session.project?.id === project);
    await pressWords("Projects in the side bar", ".cl-sidebar__action", "Projects");
    const harbour = `[...document.querySelectorAll(".cv-projects__card")].some((n) => n.textContent.includes("The harbour") && n.textContent.includes("1 session") && n.textContent.includes("Beta"))`;
    check("a_project_on_beta_says_here_how_it_stands", await until("the project's card", 60_000, async () => { for (const d of await cdp.documents()) if ((await cdp.evaluate(d.session, harbour).catch(() => false)) === true) return true; return undefined; }).then(() => true, async () => { row("projects_say", J(await alpha.app.request("projects.list", {})).slice(0, 1500)); return false; }));
    await pressWords("the project's card", ".cv-projects__open", "The harbour");
    await press("Tell every session", ".cl-project-tools button");
    const words = await until("the box for the words", 20_000, () => docWith(".cl-tell__text"));
    await press("the box for the words", ".cl-tell__text");
    await cdp.send("Input.insertText", { text: "ACCEPTANCE-TAG-ALLOFYOU" }, words);
    await pressWords("Send", ".cl-tell button", "Send");
    const toMember = async (): Promise<boolean> => (await beta.app.request<{ events: { from?: string; text?: string }[] }>("session.history", { id: member, limit: 100 })).events.some((x) => x.text?.includes("ACCEPTANCE-TAG-ALLOFYOU") === true);
    check("words_to_every_session_typed_here_reach_it_on_beta", await until("the words on Beta", 60_000, toMember).then(() => true, () => false));

    const copyWhileAway = await chatRows(alpha, beta, say, pressWords);

    // Beta away: the card stays, and says so before anyone presses.
    // (The routine's run is a session of its own, which joins the list about now and moves its rows: the press is on this one once its row is the current one.)
    await until("the session shown again", 60_000, async () => {
      const row = sessionRowSelector(session);
      if ((await docWith(`${row}[aria-current]`)) !== undefined) return true;
      await press("the session's row again", row, 20_000);
      await sleep(1_000);
      return undefined;
    });
    const third = await ask("third.txt");
    await until("the third card's buttons in the window", 45_000, () => allow(third));
    check("reachable_the_card_says_nothing_of_it", !(await says("can't be reached now. You can answer once it is back.")));
    await press("the wave", WAVE);
    await until("a talk open again", 30_000, async () => (await talks(alpha)).length === 1);
    process.kill(-beta.proc.pid!, "SIGTERM");
    check("beta_away_the_talk_says_so_and_ends", await until("why it ended", 90_000, async () => (await line()).includes("Beta can't be reached any more, so the talk ended.") && (await talks(alpha)).length === 0).then(() => true, talkRed));
    check("beta_away_the_card_says_so", await until("the line on the card", 90_000, () => says("Beta can't be reached now. You can answer once it is back.")).then(() => true, () => false));
    check("and_it_stays", (await cardsOf(alpha)).some((c) => c.id === third));
    await copyWhileAway();
  } catch (e) {
    for (const d of await cdp.documents()) {
      const state = await cdp.evaluate(d.session, `[...document.querySelectorAll(".cl-sidebar__switch-option[aria-pressed=true], .cl-sidebar__row[aria-current], .cl-move, .cl-move__here")].map(n => n.getAttribute("data-session") || n.getAttribute("aria-label") || n.innerText).join(" | ")`).catch(() => "");
      if (typeof state === "string" && state !== "") row("sidebar_and_move", state.slice(0, 600));
    }
    row("window_text", (await windowText().catch(() => "(unread)")).slice(0, 4000));
    for (const e of [alpha, beta]) row(`listed_on_${e.name}`, await listed(e));
    for (const [name, about] of [["Alpha", /cards: |sessions: |\[approvals\]/], ["Beta", /cards: |sessions: |\[approvals\]/], ["app", /sealed: |card: /]] as const) for (const l of logOf(name).split("\n").filter((x) => about.test(x)).slice(-15)) row(`log_${name}`, l.slice(0, 300));
    throw e;
  } finally {
    cdp.close();
  }
}

/** A page of Beta's in Alpha's browser panel (`--page`). */
async function pageRows(alpha: Engine, beta: Engine): Promise<void> {
  // Beta's own app runs Beta's pages, as on a person's computer.
  startApp("app-beta", beta);
  await signIn(beta);
  const work = join(beta.user, "work", "app");
  mkdirSync(work, { recursive: true });
  const said: PageSaid = { loads: [], presses: [], typed: "" };
  // The dev server: a program of its own that works in the session's folder. It tells this one what the page says, a line each.
  const code = `const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(r) { const u = new URL(r.url); console.log(u.pathname + u.search); return u.pathname === "/" ? new Response(${J(PAGE_HTML)}, { headers: { "content-type": "text/html" } }) : new Response("ok"); } }); console.log("port " + s.port);`;
  writeFileSync(join(work, "dev.ts"), code);
  const server = spawn(process.execPath, [join(work, "dev.ts")], { cwd: work, detached: true, stdio: ["ignore", "pipe", "inherit"], env: { PATH: process.env.PATH ?? "", HOME: beta.user } });
  children.push({ name: "dev-server", proc: server });
  let port = 0, rest = "";
  server.stdout!.on("data", (b: Buffer) => {
    const lines = (rest + b.toString()).split("\n");
    rest = lines.pop()!;
    for (const l of lines) {
      const u = new URL(l.startsWith("/") ? l : "/", "http://x");
      if (l.startsWith("port ")) port = Number(l.slice(5));
      else if (u.pathname === "/") said.loads.push(l);
      else if (u.pathname === "/pressed") said.presses.push({ x: Number(u.searchParams.get("x")), y: Number(u.searchParams.get("y")) });
      else if (u.pathname === "/typed") said.typed = decodeURIComponent(u.search.slice(1));
    }
  });
  await until("the dev server", 20_000, () => port > 0);

  const pressFile = join(root, "viewport-press");
  const cdpPort = startApp("app", alpha, { MOSS_TEST_VIEWPORT_PRESS_FILE: pressFile });
  cdp = await until("the app's devtools", 90_000, () => Cdp.connect(cdpPort).catch(() => undefined), 500);
  try {
    await until("the window's shell", 120_000, () => docWith(".cl-window, .cl-sidebar, [data-moss-welcome-step]"));
    await signIn(alpha);
    if ((await until("the setup guide", 30_000, () => docWith("[data-moss-welcome=skip]")).catch(() => undefined)) !== undefined) await press("Skip for now", "[data-moss-welcome=skip]").catch(() => undefined);
    // Started from here, on Beta, as a person does: Beta keeps it and it is listed here too.
    const session = (await alpha.app.request<{ session: string }>("agent.start", { backend: "moss-code", computer: "Beta", root: "home/Beta/work/app", model: "anthropic/claude-opus-5-5", prompt: "Hello" }, 60_000)).session;
    row("session", session);
    const there = await until("the session on Alpha", 60_000, async () => (await alpha.app.request<{ session: { computer: string } }>("session.get", { id: session })).session);
    check("a_session_of_beta_is_listed_here", there.computer === "Beta", there.computer);
    const servers = await alpha.app.request<{ servers: { url: string; computer: string }[]; notice?: string }>("session.servers", { id: session });
    check("its_dev_server_is_found_from_here", servers.servers.some((s) => s.url === `http://localhost:${port}/` && s.computer === "Beta"), J(servers));
    await press("the session's row", sessionRowSelector(session), 60_000);
    await press("the panel button", "button[data-panel-button]");
    await press("the Browser panel", "[data-panel-option=browser]");
    await press("Detect dev server", ".cl-browser__detect-button");
    // The look for servers asks each for its page once: only what comes after the press is the browser.
    await until("the server on Beta in the list", 30_000, () => docWith("button.cl-browser__server"));
    const looked = said.loads.length;
    await press("the server on Beta", "button.cl-browser__server");
    await until("the page opened in Beta's browser", 30_000, () => said.loads.length > looked);
    check("the_page_opened_on_beta", true, `${said.loads.length - looked} load(s)`);
    const line = async (): Promise<string> => { const s = await docWith(".cl-browser__paused-text"); return s === undefined ? "" : String(await cdp.evaluate(s, `document.querySelector(".cl-browser__paused-text")?.innerText ?? ""`)); };
    check("the_panel_says_where_it_runs", await until("the line", 20_000, async () => (await line()).startsWith("This page runs on Beta.")).catch(() => false), await line());
    check("its_picture_is_drawn_here", await until("the picture", 30_000, () => /the panel drew the host's tab \((\d+)x(\d+)\)/.test(logOf("app"))).catch(() => false), /the panel drew the host's tab \([^)]*\)/.exec(logOf("app"))?.[0] ?? "no picture");
    // The field stands at 600..900 by 380..440 in the page's own points; the panel shows the page smaller.
    // The first press only takes the page over: it was made on a picture of it.
    writeFileSync(pressFile, "750,410,early");
    check("the_panel_says_the_person_has_it", await until("the line", 20_000, async () => (await line()).includes("You have it now")).catch(() => false), await line());
    await sleep(1_000);
    check("the_first_press_only_takes_over", said.presses.length === 0 && said.typed === "", J(said));
    const landed = await until("the press at the page", 20_000, () => { if (said.presses[0] === undefined) writeFileSync(pressFile, "750,410"); return said.presses[0]; }, 1_000).catch(() => undefined);
    check("a_press_lands_where_it_was_made", landed !== undefined && Math.abs(landed.x - 750) <= 3 && Math.abs(landed.y - 410) <= 3, J(landed ?? null));
    await sleep(500);
    writeFileSync(pressFile, "750,410,typedfromhere");
    check("typing_reaches_the_page", await until("the typing", 15_000, () => said.typed === "typedfromhere").catch(() => false), said.typed);
    const told = async (): Promise<string> => J(await beta.app.request("session.history", { id: session, limit: 100 }));
    check("its_agent_is_told", await until("the notes", 20_000, async () => { const t = await told(); return t.includes(`The person opened a new tab in your browser, at http://localhost:${port}/`) && t.includes("The person took over the browser tab"); }).catch(() => false));
    await press("Give back", ".cl-browser__give-back");
    check("given_back", await until("the line", 10_000, async () => (await line()).includes("until you take over")).catch(() => false), await line());
    check("its_agent_hears_that_too", await until("the notice", 20_000, async () => (await told()).includes("The person gave the tab back")).catch(() => false));
  } catch (e) {
    row("window_text", (await windowText().catch(() => "(unread)")).slice(0, 4000));
    row("page_said", J(said));
    for (const e of [alpha, beta]) row(`listed_on_${e.name}`, await listed(e));
    // Whether each side's browser has the page as the person's: what the engine holds beside what the panel says.
    for (const e of [alpha, beta]) row(`tabs_on_${e.name}`, await e.app.request<{ tabs: { id: string; place: string; heldByUser: boolean }[] }>("browser.tabs", {}).then((r) => J(r.tabs.map((t) => [t.id, t.place, t.heldByUser ? "held" : "free"])), (err: unknown) => String(err).slice(0, 160)));
    // (Each line once: a refused word of thirteen letters hid the refused press before it.)
    for (const name of ["Alpha", "Beta", "app"]) for (const l of [...new Set(logOf(name).split("\n").filter((x) => /browser/i.test(x)))].slice(-15)) row(`log_${name}`, l.slice(0, 300));
    throw e;
  } finally {
    cdp.close();
  }
}

/** From the press on the computer's name to a screen that moves: when the stream was there, when the decoder had its first packet, when the first picture
 *  stood, and from when on two seconds went by with no more than a fifth of a second between two pictures and none half a second in the decoder. */
let seenLines = 0;
async function look(name: string, page: string): Promise<void> {
  await cdp.evaluate(page, "Object.assign(window.__joined, { unread: true, presses: [], given: [], drawn: [], configured: [] }); true");
  await press("Beta in the picker", "[data-computer=Beta]");
  await sleep(9_000);
  const s = (await cdp.evaluate(page, "(() => { const w = window.__joined; return { presses: w.presses, given: w.given, drawn: w.drawn, configured: w.configured }; })()")) as { presses: number[]; given: [number, number, number, string][]; drawn: [number, number][]; configured: number[] };
  const from = s.presses[0] ?? 0, since = (t: number | undefined): string => (t === undefined ? "never" : String(t - from)), handed = new Map(s.given.map((g) => [g[1], g[0]]));
  const drawn = s.drawn.map(([at, ts]) => ({ at, late: at - (handed.get(ts) ?? at) }));
  const even = drawn.findIndex((d, i) => { const rest = drawn.slice(i).filter((x) => x.at <= d.at + 2_000); return rest.length > 5 && rest.at(-1)!.at > d.at + 1_700 && rest.every((x, n) => x.late < 500 && (n === 0 || x.at - rest[n - 1]!.at <= 200)); });
  row(`look_${name}_ms`, `the stream ${since(s.configured[0])}, the first packet ${since(s.given[0]?.[0])}, the first picture ${since(drawn[0]?.at)}, even from ${since(even < 0 ? undefined : drawn[even]!.at)}`);
  row(`look_${name}_first_pictures`, drawn.slice(0, 14).map((d) => `${d.at - from} (${d.late} in the decoder)`).join(", ") || "none");
  row(`look_${name}_first_packets`, s.given.slice(0, 14).map((g) => `${g[0] - from}${g[3] === "key" ? ` key ${g[2]} bytes` : ""}`).join(", ") || "none");
  row(`look_${name}_each_second`, `given ${[...Array(9).keys()].map((k) => s.given.filter((g) => Math.floor((g[0] - from) / 1000) === k).length).join(" ")}, drawn ${[...Array(9).keys()].map((k) => drawn.filter((d) => Math.floor((d.at - from) / 1000) === k).length).join(" ")}`);
  for (const l of logOf("Beta").split("\n").filter((x) => /\[screen\] (displays listed|watch \S+ of display|capture started)/.test(x)).slice(seenLines)) { seenLines++; row(`look_${name}_there`, l.replace(/^.*\[screen\] /, "").slice(0, 300)); }
  await press("Stop watching", "[data-screen-stop]");
  await until("the picker again", 15_000, () => docWith("[data-computer=Beta]:not([disabled])"));
  await sleep(2_000);
}

async function main(): Promise<void> {
  const fake = startFakeAnthropic({ key: dummyKey, writePath: join(root, "w.txt"), writeContent: "x\n" });
  const [alpha, beta] = await Promise.all([
    // Alpha has the helper too, as every installed Mac does: it puts on the clipboard there what is copied on Beta.
    engine("Alpha", { MOSS_ACCEPTANCE_SCREEN_HELPER: HELPER }, { providers: { anthropic: { baseUrl: fake.url } } }),
    engine("Beta", { MOSS_ACCEPTANCE_SCREEN_HELPER: HELPER }, PAGE || SESSIONS ? { providers: { anthropic: { baseUrl: fake.url } } } : {}),
  ]);
  row("engines_up", true);
  await pair(alpha, beta);
  check("paired_over_two_link_sidecars", true);
  if (PAGE || SESSIONS) { try { if (PAGE) return await pageRows(alpha, beta);
    if (OUTPUT) return await sessionRows(alpha, beta);
    // (Each says its own red: the second runs all the same.)
    await botCardRows([alpha, beta]).catch((e: unknown) => { failed++; row("bots_error", e instanceof Error ? e.message : String(e)); });
    await startRows(alpha, beta);
    return await sessionRows(alpha, beta); } finally { fake.close(); } }
  const listed = await alpha.app.request<{ displays: { id: number; width: number; height: number; scale: number; main: boolean }[]; reason?: string; os?: string }>("screen.remote.displays", { computer: "Beta" });
  const display = listed.displays.find((d) => d.main) ?? listed.displays[0];
  check("beta_lists_a_display", display !== undefined, listed.reason ?? `${listed.os} ${display?.width}x${display?.height}@${display?.scale}`);
  if (display === undefined) return;

  // The app: MOSS Code offscreen on Alpha, with a session to put the panel beside.
  const port = startApp("app", alpha);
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
    if ((await docWith("[data-more-panels]")) !== undefined) await press("More", "[data-more-panels]");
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

    if (LOOKS) {
      for (const name of ["first", "second", "third"]) await look(name, page);
      // The watched Mac's capture program goes to rest half a minute after the last use: how somebody who looks now and then finds it.
      await sleep(40_000);
      await look("after_a_rest", page);
      // The app begun anew: its own processes start again, what the system keeps of them is still there.
      const app = children.find((c) => c.name === "app")!;
      cdp.close();
      try { process.kill(-app.proc.pid!, "SIGTERM"); } catch { /* gone */ }
      await sleep(5_000);
      const next = startApp("app-again", alpha);
      cdp = await until("the app's devtools", 90_000, () => Cdp.connect(next).catch(() => undefined), 500);
      await until("the window's shell", 120_000, () => docWith(".cl-window, .cl-sidebar"));
      if ((await docWith("[data-computer=Beta]")) === undefined) {
        await press("the session's row", sessionRowSelector(session), 60_000);
        if ((await until("the panel", 5_000, () => docWith("[data-computer=Beta]")).catch(() => undefined)) === undefined) { await press("the panel button", "button[data-panel-button]"); await press("the Screen panel", "[data-panel-option$=\"#screen\"]"); }
      }
      const again = await until("the panel's page", 20_000, () => docWith("[data-computer=Beta]:not([disabled])"));
      await cdp.evaluate(again, watchCanvas(display.width));
      await sleep(3_000);
      await look("in_the_app_begun_anew", again);
      return;
    }
    if (VIDEO !== undefined) await cdp.evaluate(page, `(() => { const V = VideoDecoder, ask = V.isConfigSupported.bind(V), most = ${J(["h264", "h264-high", "hevc"].indexOf(VIDEO))}; V.isConfigSupported = (c) => ((c.codec.startsWith("hev1") ? 2 : c.codec.startsWith("avc1.64") ? 1 : 0) > most ? Promise.resolve({ supported: false, config: c }) : ask(c)); return true; })()`);
    // Watch: live from the first second, and no press reaches the card before the person takes over.
    await press("Beta in the picker", "[data-computer=Beta]");
    await until("the first picture", 30_000, () => docWith("[data-screen-view][data-phase=live]"));
    await sleep(500);
    await take(page);
    const roots = { [String(process.pid)]: "this script", ...Object.fromEntries(children.map((c) => [String(c.proc.pid), c.name])) }, before = used(roots);
    const watchedFrom = Date.now();
    await sleep(6_000);
    const seen = await take(page), watchedSizes = seen.sizes;
    const watched = pictureRows("watch", seen, 6);
    // The best video the panel's own decoder says it takes at the size of a large display is the one it is sent: HEVC, High, else Baseline.
    const best = (await cdp.evaluate(page, `Promise.all(["hev1.1.6.L153.B0", "avc1.640034"].map((codec) => VideoDecoder.isConfigSupported({ codec, codedWidth: 3840, codedHeight: 2160 }).then((r) => r.supported === true, () => false))).then(([hevc, high]) => ({ hevc, high, came: window.__joined.codec ?? "none" }))`)) as { hevc: boolean; high: boolean; came: string };
    check("watch_best_video_it_can_decode", best.came.startsWith(best.hevc ? "hev1." : best.high ? "avc1.64" : "avc1.42"), J(best));
    row("watch_processor_seconds_of_6", `${busiest(before, roots)} (${cpus().length} cores)`);
    row("watch_plugins_started", startedSince([alpha, beta], watchedFrom));
    row("watch_panel_says", await numbersOf(page));
    if (RELAY) check("watch_is_the_smaller_video", Object.keys(watchedSizes).every((s) => Number(s.split("x")[0]) <= 1280) && /Through a relay/.test(await numbersOf(page)), await noticeOf(page));
    check("watch_shows_video", watched.fps >= (RELAY ? 2 : 5), `${watched.fps} a second; the window's decoder had each picture for ${watched.decoder} ms`);
    if (VIDEO !== undefined) {
      await sleep(5_000);
      await take(page);
      await sleep(20_000);
      pictureRows(`longer_${VIDEO}`, await take(page), 20);
      return;
    }

    // Take over: the same view, and the person's presses; the sound comes with it. What the panel would play is looked at and not played: the two
    // environments are one Mac here, and it would hear itself.
    await cdp.evaluate(page, HEAR);
    await press("Take over", "[data-screen-take]");
    await sleep(1_500);
    await sound(page, [alpha, beta]);
    await take(page);
    await sleep(15_000);
    const video = pictureRows("control", await take(page), 15);
    check("control_shows_video", video.fps >= (RELAY ? 2 : 5), `${video.fps} a second`);

    // Each press's two halves: to the card (its own clock when the click came), and from there to the picture that shows it.
    const presses: number[] = [], inward: number[] = [], outward: number[] = [];
    // Where the panel's buttons are under its picture meanwhile: what runs beside them changes each second, and a button that moves is missed.
    await cdp.evaluate(page, `(() => { const seen = window.__stop = new Set(), look = () => { const b = document.querySelector("[data-screen-stop]")?.getBoundingClientRect(), v = document.querySelector("[data-screen-view]")?.getBoundingClientRect(); if (b && v) { seen.add(Math.round(b.left) + "," + Math.round(b.top - v.bottom)); requestAnimationFrame(look); } }; look(); return true; })()`);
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
    const places = (await cdp.evaluate(page, "[...window.__stop]")) as string[];
    check("the_buttons_stay_where_they_are", places.length === 1, places.join(" "));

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
  // What is kept with the job are copies without what is secret in this run; a run cut off before this keeps none.
  if (process.env.JOINED_LOGS !== undefined) {
    const kept = `${logs}-kept`;
    mkdirSync(kept, { recursive: true });
    for (const f of readdirSync(logs)) if (f.endsWith(".log")) writeFileSync(join(kept, f), [dummyKey, ...secrets].reduce((t, s) => t.replaceAll(s, "<secret>"), readFileSync(join(logs, f), "utf8")));
  }
  // (An engine that was just ended may still hold its mounted folder. The runner is thrown away with it: said, and no row's result.)
  try { rmSync(root, { recursive: true, force: true }); } catch (e) { row("left_behind", e instanceof Error ? e.message.slice(0, 200) : String(e)); }
}

main().catch((e) => {
  failed++;
  row("error", e instanceof Error ? e.message : String(e));
  for (const name of ["Alpha", "Beta", "app", ...(PAGE ? ["app-beta"] : [])]) console.log(`--- ${name}'s last lines\n${logOf(name).split("\n").slice(-25).map((l) => l.slice(0, 300)).join("\n")}`);
}).finally(() => void cleanup().then(() => { row("result", failed === 0 ? "pass" : "fail"); process.exit(failed === 0 ? 0 : 1); }));
