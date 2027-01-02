// The simulator tool against a REAL simulator, on a GitHub macOS runner only (the `preview-device` unit runs it with the
// helper the engine fetched and the simulator it has just used; alone, `bun scripts/acceptance/simulator-real.ts` there, it fetches the pinned one). It builds the small app beside it and uses it
// through the plugin's own `Simulator` tool: starts a simulator, opens the app, reads it as text, taps by name, types, swipes, goes home, rotates and takes a
// picture. The tool's calls run the pinned helper and simctl for real; only the engine's way of starting a program is stood in for (`outside`).
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { downloadPinned } from "../release/plugin-staging";
import { PreviewHost, type PreviewHostApi } from "../../plugins/preview/host/index";
import { fieldShows } from "../../plugins/preview/host/screen";
import { runSimulator } from "../../plugins/preview/host/tools";
import { AVCC_TAG, AvccReader } from "../../plugins/preview/shared/avcc";
import { AGENT_EVENT, BAGUETTE, type AgentEvent, type Device } from "../../plugins/preview/shared/protocol";
import { checkPreviewStream, onRunner, readManifest } from "./preview-device-step";
import { settleLoad } from "./stall-watch";

const REPO = resolve(import.meta.dir, "..", "..");
if (!onRunner() || process.platform !== "darwin") { console.error("simulator-real: runs on GitHub's macOS runners only"); process.exit(2); }

const row = (line: string) => console.error(`ROW simulator ${line.replace(/\s+/g, " ")}`);
const sh = async (argv: string[], ms = 420_000) => {
  const p = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill("SIGKILL"), ms);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { out, err, code: p.signalCode === null ? code : null };
};
const must = async (argv: string[], ms?: number) => {
  const r = await sh(argv, ms);
  if (r.code !== 0) throw new Error(`${argv.slice(0, 4).join(" ")} ended with ${r.code}: ${(r.err || r.out).slice(-1500)}`);
  return r.out;
};

const dir = mkdtempSync(join(tmpdir(), "simulator-real-"));

async function helper(): Promise<string> {
  if (process.argv[2] !== undefined) return join(process.argv[2], "Baguette");
  const d = readManifest().downloads.baguette!;
  const bytes = await downloadPinned(d);
  const archive = join(dir, "helper.tar.gz");
  writeFileSync(archive, bytes);
  const to = join(dir, "helper");
  mkdirSync(to);
  await must(["/usr/bin/tar", "-xzf", archive, "-C", to]);
  const root = join(to, d.root!);
  row(`helper archive_bytes=${bytes.length} unpacked_kb=${(await must(["/usr/bin/du", "-sk", root])).split("\t")[0]}`);
  const program = join(root, "Baguette");
  chmodSync(program, 0o755);
  return program;
}

async function sampleApp(): Promise<string> {
  const app = join(dir, "Sample.app");
  mkdirSync(app);
  cpSync(join(REPO, "scripts/acceptance/simulator-sample/Info.plist"), join(app, "Info.plist"));
  await must(["/usr/bin/xcrun", "-sdk", "iphonesimulator", "swiftc", "-target", "arm64-apple-ios17.0-simulator", "-parse-as-library", "-O", join(REPO, "scripts/acceptance/simulator-sample/Sample.swift"), "-o", join(app, "Sample")]);
  await must(["/usr/bin/codesign", "-s", "-", "-f", app]);
  return app;
}

const [program, app] = await Promise.all([helper(), sampleApp()]);

// The engine's `outside` calls, with the same programs and named processes.
const real = (p: string) => (p === BAGUETTE ? program : p);
const running = new Map<string, ReturnType<typeof Bun.spawn>>();
const events: AgentEvent[] = [];
/** What the panel's stream carried since it was last opened. */
let frames: Uint8Array[] = [];
/** What the log says when a row is red: each program's time, and what went to the simulator with its time. */
const ran: string[] = [];
const programs: { at: number; line: string }[] = [];
const sent: { at: number; line: string }[] = [];
const api: PreviewHostApi = {
  outside: {
    run: async (p, args = [], o) => { const from = Date.now(); const r = await sh([real(p), ...args], o?.timeoutMs); ran.push(`${args.slice(0, 2).join(" ")} ${Date.now() - from} ms`); programs.push({ at: from, line: `${args.slice(0, 6).join(" ").slice(0, 160)} ${Date.now() - from} ms` }); return { code: r.code, stdout: r.out, stderr: r.err }; },
    stop: async (name: string) => { const c = running.get(name); running.delete(name); c?.kill(); await c?.exited; },
    spawn: (async (p: string, args: readonly string[], o: { name: string }) => {
      const child = Bun.spawn([real(p), ...args], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
      running.set(o.name, child);
      const stdin = new WritableStream<Uint8Array>({ write(b) { for (const line of new TextDecoder().decode(b).trim().split("\n")) sent.push({ at: Date.now(), line }); child.stdin.write(b); child.stdin.flush(); }, close() { child.stdin.end(); } });
      return { name: o.name, stdout: child.stdout, stdin, exited: child.exited.then((code) => ({ code, signal: null })) };
    }) as never,
  },
  ui: { send: (event, data) => { if (event === AGENT_EVENT) events.push(data as AgentEvent); } },
  streams: { open: async () => { frames = []; return new WritableStream<Uint8Array>({ write(b) { frames.push(b.slice()); } }); } },
  downloads: { status: async () => ({ state: "ready", size: 1 }), fetch: async () => ({ base: "" }) },
};
/** The panel itself with the simulator's own video in it and an agent's touch where it was, light and dark: printed into the log. */
async function panelPictures(device: Device, touch: AgentEvent): Promise<void> {
  // A stream begins with its configuration and a whole picture. The page gets those and the few frames after them, once the stream has ended: the runner's
  // three cores then have the picture alone.
  await host.close({ owner: "watching" });
  await host.open({ udid: device.udid, owner: "watching" });
  const chunks = () => { const r = new AvccReader(); return frames.flatMap((f) => r.push(f)); };
  const whole = () => chunks().findIndex((c) => c.tag === AVCC_TAG.key && c.payload.length > 0);
  for (let i = 0; i < 120 && whole() === -1; i++) await Bun.sleep(500);
  await Bun.sleep(1000);
  await host.close({ owner: "watching" });
  const stream = chunks().slice(0, whole() + 11).map((c) => {
    const head = Buffer.alloc(5);
    head.writeUInt32BE(1 + c.payload.length);
    head[4] = c.tag;
    return Buffer.concat([head, c.payload]).toString("base64");
  });
  const out = join(dir, "panel");
  const plugin = join(REPO, "plugins/preview");
  const built = await Bun.build({
    entrypoints: [join(plugin, "test/panel-page.tsx")], outdir: out, target: "browser", format: "iife", naming: "page.[ext]", define: { "process.env.NODE_ENV": '"production"' },
    // One React for the panel and the kit.
    plugins: [{ name: "one-react", setup(b) { b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, (a) => ({ path: Bun.resolveSync(a.path, plugin) })); } }],
    ...{ macros: false },
  });
  if (!built.success) throw new AggregateError(built.logs, "the panel's page did not build");
  writeFileSync(join(out, "data.js"), `window.PANEL = ${JSON.stringify({ device, stream, agent: touch })};`);
  writeFileSync(join(out, "page.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="page.css"><style>html,body,#root{height:100%;margin:0}</style><div id="root"></div><script src="data.js"></script><script src="page.js"></script>');
  const electron = createRequire(join(REPO, "apps/desktop/package.json"))("electron") as string;
  const shot = await sh([electron, join(REPO, "scripts/acceptance/simulator-panel-shot.cjs"), join(out, "page.html"), out], 120_000);
  if (shot.code !== 0) row(`the panel's page said: ${shot.err.slice(-1500)}`);
  for (const theme of ["light", "dark"]) {
    const file = join(out, `${theme}.jpg`);
    if (!existsSync(file)) continue;
    const bytes = readFileSync(file);
    const name = `simulator-panel-touch-${theme}.jpg`;
    console.error([`@@BEGIN simulator ${name} ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`, ...bytes.toString("base64").match(/.{1,3000}/g)!.map((l) => `@@D ${l}`), `@@END simulator ${name}`].join("\n"));
  }
  check("the panel shows its picture and the mark of the tap, light and dark", shot.code === 0, shot.err);
}

// The setting that keeps a key from repeating stays until the stop: the long press below has a program of its own, which can take long to start here.
const host = new PreviewHost(api, { keyRestMs: 10 * 60_000 });
const caller = { currentCaller: async () => ({ sessionId: "simulator-real", sessionKind: "coding" as const }) };

let bad = 0;
/** The simulator whose red rows are told in full, the start of the last call, and whether a row after it was red. */
let told: string | undefined, called = 0, red = false;
const check = (what: string, good: boolean, seen = "") => {
  row(`${good ? "PASS" : "FAIL"} ${what}${good ? "" : ` | ${seen.slice(0, 1500)}`}`);
  if (!good) { bad++; red = true; }
};
// Machine-wide CPU time over the full call. Wall time alone cannot tell a busy runner
// from an app that has yet to publish its accessibility tree.
const cpu = () => cpus().reduce((sum, { times: t }) => ({
  idle: sum.idle + t.idle, total: sum.total + t.idle + t.user + t.nice + t.sys + t.irq,
}), { idle: 0, total: 0 });
const use = async (args: Record<string, unknown>) => {
  if (red && told !== undefined) await courseOfEvents(told, called);
  red = false;
  called = Date.now();
  const first = sent.length;
  const startCPU = cpu();
  const from = Date.now();
  const r = await runSimulator(host.simulators, caller, args);
  const ms = Date.now() - from;
  const endCPU = cpu();
  const idle = endCPU.total > startCPU.total ? Math.round(100 * (endCPU.idle - startCPU.idle) / (endCPU.total - startCPU.total)) : undefined;
  if (["tap", "type", "button", "swipe"].includes(String(args.do))) {
    const reads = sent.slice(first).filter(e => e.line.includes('"describe_ui"')).length;
    row(`${args.do} call_ms=${ms} cpu_idle=${idle === undefined ? "unknown" : idle + "%"} screen_reads=${reads}`);
  }
  if (args.do === "swipe") {
    const events = sent.slice(first).filter(e => e.line.includes('"touch1-'));
    if (events.length) row(`swipe ${args.value ?? "edge"} stroke_ms=${events.at(-1)!.at - events[0]!.at} call_ms=${ms} read=${args.then === "read"}`);
  }
  const text = r.content.map((c) => (c.type === "text" ? c.text : `(picture ${c.data.length} characters)`)).join("\n");
  console.error(`> ${JSON.stringify(args)}  ${Date.now() - from} ms${r.isError ? "  FAILED" : ""}\n${text.split("\n").map((l) => `    ${l}`).join("\n")}`);
  return { text, failed: r.isError === true, content: r.content, ms: Date.now() - from };
};

/** A red row's course of events: what went to the simulator and what the app itself got of it, each with its time. It repeats nothing. */
async function courseOfEvents(udid: string, from: number): Promise<void> {
  for (const s of [...sent.filter((s) => s.at >= from && !/"describe_ui"|-move"/.test(s.line)), ...programs.filter((p) => p.at >= from)].sort((x, y) => x.at - y.at)) row(`course ${new Date(s.at).toISOString().slice(11, 23)} sent ${s.line.slice(0, 200)}`);
  const reads = sent.filter((s) => s.at >= from && s.line.includes('"describe_ui"')).map((s) => new Date(s.at).toISOString().slice(11, 23));
  row(`course screens asked for at ${reads.join(", ")}`);
  const got = await sh(["/usr/bin/xcrun", "simctl", "spawn", udid, "log", "show", "--last", `${Math.ceil((Date.now() - from) / 60_000) + 1}m`, "--style", "compact", "--predicate", 'process == "Sample" AND (eventMessage BEGINSWITH "TOUCH began" OR eventMessage BEGINSWITH "TOUCH ended" OR eventMessage BEGINSWITH "TEXT")'], 60_000);
  // The runner's clock and the log's are both on UTC.
  const since = new Date(from).toISOString().slice(11, 23);
  for (const l of got.out.split("\n")) { const i = l.search(/(TOUCH|TEXT) /); if (i > 0 && l.slice(11, 23) >= since) row(`course ${l.slice(11, 23)} app ${l.slice(i)}`); }
}

// Sample has one field. Compare its entire value, independently of its label, position and focus.
function entered(result: Awaited<ReturnType<typeof use>>, expected: string): boolean {
  const value = /^field .*? = ("(?:[^"\\]|\\.)*") /m.exec(result.text)?.[1];
  return !result.failed && !result.text.includes("Check it before typing again") && value !== undefined && fieldShows(JSON.parse(value), expected, true);
}

async function tablet(): Promise<void> {
  const pad = (await host.devices()).devices.find(d => d.name.startsWith("iPad") && d.udid === process.argv[3] && d.state === "Shutdown");
  if (!pad) throw new Error("The selected iPad must be stopped before the check");
  const start = await use({ do: "start", simulator: pad.udid });
  check("it starts an iPad", !start.failed && start.text.startsWith("Started iPad"), start.text);
  if (start.failed) return;
  try {
    // A new iPad's own first start (its widgets, its wallpapers) keeps every CPU of the runner busy for minutes after it has booted. The app and the keys
    // are for afterwards, as the acceptance run's own rows are.
    await settleLoad((line) => row(line));
    await checkPreviewStream(program, pad.udid);
    const opened = await use({ do: "open", value: app, then: "read" });
    const size = /, (\d+)x(\d+) (?:portrait|landscape)/.exec(opened.text);
    check("iPad reads the app at tablet size", !opened.failed && opened.text.includes('button "Greet"') && !!size && Math.min(Number(size[1]), Number(size[2])) >= 700, opened.text);
    if (opened.failed) throw new Error("The iPad app didn't open");
    const typed = await use({ do: "type", name: "name-field", value: "Luna", then: "read" });
    check("iPad types by field name", entered(typed, "Luna"), typed.text);
    const greeted = await use({ do: "tap", name: "Greet", then: "read" });
    check("iPad taps by name", !greeted.failed && greeted.text.includes('text "Hello, Luna"'), greeted.text);
    const home = await use({ do: "button", value: "home", then: "read" });
    check("iPad Home leaves the app", !home.failed && !home.text.includes('app "Sample"') && !home.text.includes('button "Greet"') && !home.text.includes("wasn't confirmed"), home.text);
  } finally {
    const stopped = await use({ do: "stop", simulator: pad.udid });
    check("it stops the iPad", !stopped.failed && (await host.devices()).devices.some(d => d.udid === pad.udid && d.state === "Shutdown"), stopped.text);
  }
}

async function phone(): Promise<void> {
  const none = await use({ do: "read" });
  check("with no simulator running it says how to start one", none.failed && none.text.includes('do: "start"'), none.text);
  const started = await use({ do: "start", ...(process.argv[3] !== undefined ? { simulator: process.argv[3] } : {}) });
  check("it starts an iPhone", !started.failed && /^Started iPhone/.test(started.text), started.text);
  if (started.failed) throw new Error("no simulator to go on with");
  if (process.argv[3] !== undefined) {
    row(`runtime ready=iPhone cold_boot_ms=${started.ms}`);
    await checkPreviewStream(program, process.argv[3]);
  }
  check("the list shows it as this session's", / · running · this session/.test((await use({ do: "list" })).text));

  const udid = (await host.devices()).devices.find(d => d.state === "Booted" && d.name.startsWith("iPhone") && (process.argv[3] === undefined || d.udid === process.argv[3]))!.udid;
  told = udid;
  ran.length = 0;
  const opened = await use({ do: "open", value: app, then: "read" });
  row(`the first start took ${ran.join(", ")}`);
  check("it installs and opens the app and reads it as text", !opened.failed && opened.text.includes('button "Greet"') && opened.text.includes('text "Nobody yet"'), opened.text);
  if (opened.failed) throw new Error("the app didn't open, and all that follows needs it");
  // From here the panel's picture runs beside the agent, as when a person watches. The app's first start goes without it: that alone takes the runner one
  // to three minutes, with the video or without.
  check("the panel's picture opens beside it", (await host.open({ udid, owner: "watching" })).kind === "streaming");
  check("the status bar is left out", !/battery|Wi-Fi/.test(opened.text), opened.text);
  check("what is below the screen is left out", opened.text.includes('"Row 1"') && !opened.text.includes('"Row 40"'), opened.text);
  check("the button that is off says so", /button "Not now" .* disabled/.test(opened.text), opened.text);
  const field = await use({ do: "tap", name: "Your name", then: "read" });
  check("an open keyboard is one line", field.text.includes("\nkeyboard ") && !field.text.includes('button "q"'), field.text);
  const typed = await use({ do: "type", name: "name-field", value: "Luna", then: "read" });
  check("it types into the field by its name", entered(typed, "Luna"), typed.text);
  events.length = 0;
  const greeted = await use({ do: "tap", name: "Greet", then: "read" });
  check("a tap by name changes the app", greeted.text.includes('text "Hello, Luna"'), greeted.text);
  check("the panel was told where the tap was", events.some((e) => e.touch?.up === false && e.touch.points.length === 1) && events.some((e) => e.touch?.up === true), JSON.stringify(events));
  const touch = events.find((e) => e.touch?.up === false);
  if (touch !== undefined) await panelPictures((await host.devices()).devices.find((d) => d.udid === udid)!, touch);
  const other = await use({ do: "type", name: "name-field", value: "Zoë 日", clear: true, then: "read" });
  check("other alphabets, in place of what was there", entered(other, "Zoë 日"), other.text);
  // A Mac that stalls delivers a key's release late, which to iOS is a key held down. Here it is held for that long on purpose.
  await use({ do: "key", value: "cmd+a" });
  const long = await sh([program, "key", "--udid", udid, "--code", "KeyV", "--modifiers", "command", "--duration", "1.5"]);
  const once = await use({ do: "read" });
  check("a paste whose key stays down for 1.5 s enters the text once", long.code === 0 && entered(once, "Zoë 日"), `${long.err} ${once.text}`);
  await use({ do: "key", value: "Enter" });
  const two = await use({ do: "tap", name: "Delete" });
  check("two of one name tap nothing and are both said", two.failed && two.text.startsWith('2 elements are named "Delete"'), two.text);
  const loud = await use({ do: "tap", name: "Loud", kind: "switch", then: "read" });
  check("a switch turns on", /switch "Loud" = "on"/.test(loud.text), loud.text);
  const held = await use({ do: "tap", name: "Hold me 0", hold: 1, then: "read" });
  check("a long press is a long press", held.text.includes('"Hold me 1"'), held.text);
  let linked = await use({ do: "link", value: "mosssample://came-in", then: "read" });
  if (linked.text.includes('button "Open"')) linked = await use({ do: "tap", name: "Open", then: "read" });
  check("a link opens in the app", linked.text.includes('"Link came-in"'), linked.text);
  const swiped = await use({ do: "swipe", value: "up", then: "read" });
  check("a swipe scrolls the list", !swiped.text.includes('button "Greet"') && /"Row 1\d"/.test(swiped.text), swiped.text);
  await use({ do: "swipe", value: "down" });
  const back = await use({ do: "swipe", value: "down", then: "read" });
  check("and back", back.text.includes('button "Greet"'), back.text);
  const second = await use({ do: "tap", name: "More", then: "read" });
  check("a second page", second.text.includes('"Size as it was"'), second.text);
  const pinched = await use({ do: "path", paths: [[[180, 500], [60, 500, 400]], [[220, 500], [340, 500, 400]]], then: "read" });
  check("two fingers pinch", pinched.text.includes('"Size larger"'), pinched.text);
  sent.length = 0;
  const edge = await use({ do: "swipe", x: 0, y: 500, toX: 330, toY: 500, then: "read" });
  check("a swipe from the edge goes back", edge.text.includes('button "Greet"'), edge.text);
  if (!edge.text.includes('button "Greet"')) {
    // Its row stays red. What was sent and what the app got of it go to the log, and the rows after it go on from the first page.
    const touches = sent.filter((s) => s.line.includes('"touch'));
    row(`edge sent ${touches.map((s) => { const t = JSON.parse(s.line) as { type: string; x: number }; return `${t.type.slice(7)} ${Math.round(t.x)}@${s.at - touches[0]!.at}`; }).join(", ")}`);
    const got = await sh(["/usr/bin/xcrun", "simctl", "spawn", udid, "log", "show", "--last", "1m", "--style", "compact", "--predicate", 'process == "Sample" AND eventMessage BEGINSWITH "TOUCH"']);
    for (const l of got.out.split("\n").filter((l) => l.includes("TOUCH"))) row(`edge app ${l.slice(11, 23)} ${l.slice(l.indexOf("TOUCH"))}`);
    await use({ do: "tap", name: "Sample", kind: "button", then: "read" });
  }

  // Independent trips without a pinch. A failure is counted once, with no second swipe.
  for (let i = 1; i <= 9; i++) {
    const page = await use({ do: "tap", name: "More", then: "read" });
    check(`trip ${i} opens the second page`, !page.failed && page.text.includes('"Size as it was"'), page.text);
    const swipe = await use({ do: "swipe", x: 0, y: 500, toX: 330, toY: 500, then: "read" });
    const back = !swipe.failed && swipe.text.includes('button "Greet"');
    check(`trip ${i} goes back without a pinch`, back, swipe.text);
    if (!back) await use({ do: "tap", name: "Sample", kind: "button", then: "read" });
  }

  const picture = await use({ do: "picture" });
  const size = /picture (\d+)x(\d+)/.exec(picture.text);
  const read = /, (\d+)x(\d+) portrait/.exec(back.text);
  check("a picture has the screen's own size in points", size !== null && read !== null && size[1] === read[1] && size[2] === read[2], `${picture.text} / ${read?.[0]}`);

  const wide = await use({ do: "rotate", value: "landscape-left", then: "read" });
  check("it turns, and the app with it", /, (\d+)x(\d+) landscape-left/.test(wide.text) && Number(/, (\d+)x/.exec(wide.text)![1]) > 600, wide.text);
  const more = await use({ do: "tap", name: "Greet", then: "read" });
  check("a tap by name lands on the turned screen", !more.failed && more.text.normalize("NFC").includes('text "Hello, Zoë 日"'), more.text);
  const wideShot = await use({ do: "picture" });
  const w = /picture (\d+)x(\d+)/.exec(wideShot.text);
  check("the turned picture is wide", w !== null && Number(w[1]) > Number(w[2]), wideShot.text);
  // For the eye, as text in the log: the picture made small.
  const shot = wideShot.content.find((c) => c.type === "image");
  if (shot?.type === "image") {
    const file = join(dir, "wide.png");
    writeFileSync(file, Buffer.from(shot.data, "base64"));
    await must(["/usr/bin/sips", "-Z", "480", "-s", "format", "jpeg", "-s", "formatOptions", "45", file, "--out", join(dir, "wide.jpg")]);
    row(`picture-of-the-turned-screen jpeg base64 ${Buffer.from(await Bun.file(join(dir, "wide.jpg")).arrayBuffer()).toString("base64")}`);
  }
  await use({ do: "rotate", value: "landscape-right" });
  const right = await use({ do: "tap", name: "Loud", kind: "switch", then: "read" });
  check("and on the screen turned the other way", / landscape-right/.test(right.text) && /switch "Loud" = "off"/.test(right.text), right.text);
  await use({ do: "rotate", value: "portrait" });

  const dark = await use({ do: "appearance", value: "dark" });
  check("light and dark", !dark.failed && (await must(["/usr/bin/xcrun", "simctl", "ui", udid, "appearance"])).trim() === "dark", dark.text);
  const home = await use({ do: "button", value: "home", then: "read" });
  check("Home leaves the app", !home.failed && !home.text.includes('button "Greet"') && !home.text.includes('app "Sample"'), home.text);
  const again = await use({ do: "open", value: "com.waifucave.moss.sample", then: "read" });
  check("it opens an app again by its bundle id", again.text.includes('app "Sample"'), again.text);
  const times: number[] = [];
  for (let i = 0; i < 5; i++) times.push((await use({ do: "tap", name: "Greet" })).ms);
  row(`a tap by name takes ms=${times.join(",")}`);
  const locked = await use({ do: "button", value: "lock", then: "read" });
  check("it locks", !locked.failed && !locked.text.includes('app "Sample"'), locked.text);
  const stopped = await use({ do: "stop" });
  told = undefined;
  const repeat = await sh(["/usr/bin/plutil", "-extract", "KeyRepeatEnabled", "raw", "-o", "-", join(homedir(), "Library/Developer/CoreSimulator/Devices", udid, "data/Library/Preferences/com.apple.Accessibility.plist")]);
  check("the simulator's key repeat is as it was", repeat.code !== 0 && /KeyRepeatEnabled|No value/i.test(repeat.out + repeat.err), `${repeat.code} ${repeat.out} ${repeat.err}`);
  check("it stops", !stopped.failed && (await use({ do: "list" })).text.includes("· running") === false, stopped.text);
  check("runtime shutdown=confirmed", (await host.devices()).devices.some(d => d.udid === udid && d.state === "Shutdown"));
}

try {
  if (process.argv[4] === "iPad") await tablet();
  else await phone();
  check("no process of the helper is left", running.size === 0, [...running.keys()].join(","));
} finally {
  await host.dispose();
}
row(`checks failed=${bad}`);
process.exit(bad === 0 ? 0 : 1);
