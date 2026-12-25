// A day with MOSS Code, walked as a person walks it: the app offscreen over a real engine on a throwaway home, a made-up model that
// writes at a real one's pace (walk-model.ts), real presses and keys, and a picture before, right after and some time after each of
// them. Around every step the page itself is measured: how long until the window answered, what moved that nobody moved, whether the
// conversation stood empty or lost its place, how long it stood still, and which words on screen are the program's own.
//
//   WALK_PART=morning|several|breaks bun scripts/acceptance/ui-probe.ts apps/desktop/scripts/walk-probe.ts
//
// It is walked by hand before a release (pictures-code.yml, walk_only) and is no gate: what it prints as `FINDING` is for a person to
// look at with the pictures beside it. A station that can't be reached is said (`NOT WALKED`) and fails the job at its end.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync, appendFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { MossClient } from "../../../scripts/acceptance/client";
import type { FakeProvider } from "../../../scripts/acceptance/fake-anthropic";
import { NOTE, startWalkModel, type Call, type Turn, type WalkModel } from "./walk-model";

interface Again { stopEngine(): Promise<void>; crashEngine(): Promise<void>; startEngine(): Promise<MossClient>; closeApp(quit: (p: { kill(signal?: string): boolean }) => void): Promise<boolean>; openApp(): Promise<{ cdp: Cdp; rpc: MossClient }> }
interface Ctx { cdp: Cdp; rpc: MossClient; home: string; fake: FakeProvider; root: string; logs: string; dummyKey: string; again: Again }

const OUT = process.env.PICTURES_OUT ?? join(process.cwd(), ".pictures-out");
const PART = process.env.WALK_PART ?? "morning";
const MODEL = "anthropic/claude-opus-5-5";
const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const say = (line: string) => { console.log(`walk: ${line}`); try { appendFileSync(join(OUT, "WALK.txt"), `${line}\n`); } catch { /* before the folder is there */ } };

/** Words of the program's own that a person should never read (their own files' and commands' words are left out by where they stand). */
const TECHNICAL = /\bundefined\b|\bNaN\b|\[object |\bE(?:NOENT|PERM|CONN\w+|PIPE|ACCES)\b|\b(?:session|agent|toolu|msg|card)_[A-Za-z0-9]{6,}|\bmcp__\w+|-32\d{3}\b|\bdaemon\b|\bRPC\b|\bsocket\b|\bstack trace\b|\bnull\b|"type":|\b[45]\d\d (?:error|\{)|\bexit code\b|system-reminder|task-notification/;

/** Page script: watches one step. The first change after the person's press or key, what shifted without them, the longest time without
 *  a frame, and how the conversation stood at every frame (its units, whether it is at its end, its title), kept when it changes. */
const ARM = `(() => {
  window.__walk?.stop();
  const w = { t0: performance.now(), input: null, first: null, shifts: [], gap: 0, gapAt: 0, seen: [], long: [], idle: 0, idleAt: 0, on: true };
  const name = (n) => { const e = n && n.nodeType === 1 ? n : n && n.parentElement; return e ? (typeof e.className === 'string' && e.className ? '.' + e.className.split(/\\s+/)[0] : e.tagName.toLowerCase()) : '?'; };
  const now = () => Math.round(performance.now() - w.t0);
  const input = () => { if (w.input === null) w.input = performance.now(); };
  for (const t of ['pointerdown', 'keydown', 'wheel']) document.addEventListener(t, input, { capture: true, passive: true });
  const mo = new MutationObserver(() => { if (w.input !== null && w.first === null) w.first = Math.round(performance.now() - w.input); });
  mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  let po; try { po = new PerformanceObserver((l) => { for (const e of l.getEntries()) if (w.shifts.length < 40) w.shifts.push({ at: Math.round(e.startTime - w.t0), v: Math.round(e.value * 1000) / 1000, own: e.hadRecentInput, of: (e.sources || []).slice(0, 3).map((s) => name(s.node) + ' ' + [s.previousRect, s.currentRect].map((r) => [r.x, r.y, r.width, r.height].map(Math.round).join(',')).join(' > ')) }); }); po.observe({ type: 'layout-shift' }); } catch {}
  // What held a window that stands still: a long task of this page, the page's clock itself, or only the frames that don't come.
  let lo; try { lo = new PerformanceObserver((l) => { for (const e of l.getEntries()) if (w.long.length < 20 && e.duration > 300) w.long.push([Math.round(e.startTime - w.t0), Math.round(e.duration), (e.attribution || []).map((a) => a.name + ':' + (a.containerSrc || a.containerName || '')).join(',')]); }); lo.observe({ type: 'longtask' }); } catch {}
  let beat = performance.now(); const clock = setInterval(() => { const t = performance.now(); if (t - beat > w.idle) { w.idle = Math.round(t - beat); w.idleAt = now(); } beat = t; }, 100);
  let last = performance.now(), sig = '';
  const tick = () => {
    if (!w.on) return;
    const t = performance.now(); if (t - last > w.gap) { w.gap = Math.round(t - last); w.gapAt = now(); } last = t;
    const v = document.querySelector('.cl-conv__viewport');
    const units = document.querySelectorAll('.cl-conv__unit').length;
    const end = v ? (v.scrollHeight - v.clientHeight - v.scrollTop < 6 ? 'end' : 'up') : '-';
    const row = document.querySelector('.cl-sidebar__row[aria-current]');
    const fine = window.__walkFine && v ? ' top ' + Math.round(v.scrollTop) + ' of ' + v.scrollHeight + ', view ' + v.clientHeight + ', column ' + (v.querySelector('.cl-conv__column') || v).offsetHeight + ', dock ' + getComputedStyle(v).getPropertyValue('--cl-dock-height') + (v.querySelector('.cl-conv__stack') ? ', a card' : '') + ', jump ' + !!document.querySelector('.cl-conv__jump, .cl-conv [aria-label^=Jump]') : '';
    const s = [document.querySelector('.cl-composer') ? 'box' : document.querySelector('.cv-start__field') ? 'start' : 'nobox', 'units ' + units, end, (row && row.innerText || '').split('\\n')[0].slice(0, 24)].join(' · ') + fine;
    if (s !== sig) { sig = s; if (w.seen.length < 30) w.seen.push(now() + ' ms ' + s); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  w.stop = () => { w.on = false; mo.disconnect(); po?.disconnect(); lo?.disconnect(); clearInterval(clock); for (const t of ['pointerdown', 'keydown', 'wheel']) document.removeEventListener(t, input, { capture: true }); };
  window.__walk = w;
  return true;
})()`;
const READ = `(() => { const w = window.__walk; if (!w) return null; w.stop(); return JSON.stringify({ first: w.first, input: w.input !== null, shifts: w.shifts, gap: w.gap, gapAt: w.gapAt, long: w.long, idle: w.idle, idleAt: w.idleAt, from: new Date(performance.timeOrigin + w.t0).toISOString(), hidden: document.visibilityState, seen: w.seen }); })()`;
/** The words a person reads now, without what they or a command wrote (their messages, files, commands and the terminal). */
const SEEN_WORDS = `(() => {
  const out = [];
  const skip = '.cl-conv-user, .cl-term, .cl-files__preview, .cl-diff-line, .cl-conv-diff, pre, code, .cl-conv-call__detail, .cl-conv-md, textarea, script, style';
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) { const e = n.parentElement; const t = n.textContent.trim(); if (!t || !e || e.closest(skip)) continue; const b = e.getBoundingClientRect(); if (b.width === 0 || b.height === 0) continue; out.push(t); }
  return out.join('\\n');
})()`;

export async function run(ctx: Ctx): Promise<void> {
  let { cdp, rpc } = ctx;
  mkdirSync(OUT, { recursive: true });
  const SEAMS = JSON.parse((process.env.PROBE_APP_ENV ?? "{}").replaceAll("@ROOT@", ctx.root.replaceAll("\\", "/"))) as Record<string, string>;
  const seam = (name: string, text: string) => { const f = SEAMS[name]; if (f !== undefined) writeFileSync(f, text); else say(`no seam ${name}`); };
  const userHome = join(ctx.root, "user");
  const letter = { morning: "A", several: "B", breaks: "C" }[PART] ?? "X";
  const missed: string[] = [];
  let findings = 0;
  let n = 0;
  const finding = (at: string, text: string) => { findings++; say(`FINDING ${at}: ${text}`); };

  // -------------------------------------------------------------------------------------------------------------------------------
  // The window.
  const until = async <T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined, every = 150): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) { const v = await probe(); if (v !== undefined && v !== null && (v as unknown) !== false) return v; if (Date.now() > end) throw new Error(`${what}: not within ${Math.round(ms / 1000)} s`); await sleep(every); }
  };
  let treeSession: string | undefined;
  /** The document that draws the window (sidebar, conversation, panels), or the setup guide while there is one: the guide's page stays in
   *  the window's own document, hidden, once it is over. */
  const IS_WINDOW = "!!document.querySelector('.cl-sidebar__action, .cl-composer, .cv-start__field') ? 2 : [...document.querySelectorAll('[data-moss-welcome-step]')].some((e) => e.getBoundingClientRect().width > 0) ? 1 : 0";
  const tree = async (): Promise<string> => {
    if (treeSession !== undefined && Number(await cdp.evaluate(treeSession, IS_WINDOW).catch(() => 0)) > 0) return treeSession;
    return treeSession = await until("the window", 90_000, async () => {
      const seen = await Promise.all((await cdp.documents()).map(async (d) => ({ s: d.session, n: Number(await cdp.evaluate(d.session, IS_WINDOW).catch(() => 0)) })));
      return seen.filter((x) => x.n > 0).sort((x, y) => (PART === "morning" && !guided ? x.n - y.n : y.n - x.n))[0]?.s;
    });
  };
  /** The setup guide is over: the window behind it is the one looked at. */
  let guided = PART !== "morning";
  const page = async <T = unknown>(js: string): Promise<T> => (await cdp.evaluate(await tree(), js)) as T;
  const has = (sel: string, text?: string) => page<boolean>(`[...document.querySelectorAll(${J(sel)})].some((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && ${text === undefined ? "true" : `(e.innerText || e.getAttribute('aria-label') || '').includes(${J(text)})`}; })`).catch(() => false);
  const wait = (sel: string, text?: string, ms = 20_000) => until(`${sel}${text === undefined ? "" : ` "${text}"`}`, ms, async () => ((await has(sel, text)) ? true : undefined));
  const root = () => until("the window's page", 30_000, async () => (await cdp.documents()).find((d) => d.url === "moss-core://app/"));
  const picture = async (file: string): Promise<void> => {
    const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 72 }, (await root()).session);
    writeFileSync(join(OUT, `${file}.jpg`), Buffer.from(shot.data, "base64"));
  };
  const key = async (name: string, code: number, modifiers = 0, text?: string) => {
    const s = await tree();
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: code, modifiers, ...(text !== undefined ? { text } : {}) }, s);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: code, modifiers }, s);
  };
  const enter = () => key("Enter", 13, 0, "\r");
  /** What sends something goes by the mouse here: the app sends only after a press its own window saw, and a key sent through DevTools isn't one. */
  const send = () => press(".cl-composer__send, .cv-start__send");
  const escape = () => key("Escape", 27);
  /** Types as a person does, a letter at a time. */
  const type = async (text: string, pace = 12) => { const s = await tree(); for (const c of text) { await cdp.send("Input.dispatchKeyEvent", { type: "char", text: c, key: c }, s); if (pace > 0) await sleep(pace); } };
  const press = async (sel: string, text?: string, ms = 15_000) => {
    const at = await until(`${sel}${text === undefined ? "" : ` "${text}"`}`, ms, async () => cdp.centerOf(await tree(), sel, text).catch(() => undefined));
    await cdp.click(await tree(), at.x, at.y);
  };
  const wheel = async (dy: number, sel = ".cl-conv__viewport") => {
    const at = await page<[number, number] | null>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
    if (at !== null) await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at[0], y: at[1], deltaX: 0, deltaY: dy }, await tree());
  };
  /** The conversation has nothing running (no Stop in the box) for a moment. */
  const idle = async (ms = 120_000) => { let quiet = 0; await until("the turn's end", ms, async () => { quiet = (await has(".cl-composer__stop")) ? 0 : quiet + 1; return quiet >= 6 ? true : undefined; }, 200); };

  interface StepOptions { /** How long it is watched after the act. */ settle?: number; /** The step is meant to move things (a page change): a shift is not a finding. */ moves?: boolean; /** Pictures while it goes on. */ film?: number; /** Nothing is expected to answer (a wait). */ quiet?: boolean; done?: () => Promise<unknown> }
  /** One thing a person does: measured, and pictured right after it and once it is settled. */
  // What the page itself did in a step in which it stood still: the functions that held it, with who called them (Windows, where the row's menu stands still each time).
  type Profile = { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }[]; startTime: number; samples?: number[]; timeDeltas?: number[] };
  const profiled = async (): Promise<(() => Promise<Profile | undefined>)> => {
    if (process.platform !== "win32") return async () => undefined;
    const s = await tree();
    const begun = await cdp.send("Profiler.enable", {}, s).then(() => cdp.send("Profiler.setSamplingInterval", { interval: 2_000 }, s)).then(() => cdp.send("Profiler.start", {}, s)).then(() => true, () => false);
    return async () => (begun ? cdp.send<{ profile: Profile }>("Profiler.stop", {}, s).then((r) => r.profile, () => undefined) : undefined);
  };
  const heldBy = (p: Profile): string => {
    const node = new Map(p.nodes.map((x) => [x.id, x])), above = new Map(p.nodes.flatMap((x) => (x.children ?? []).map((c) => [c, x.id] as const)));
    const named = (id: number): string => { const f = node.get(id)!.callFrame; return `${f.functionName || "(no name)"} ${f.url.split("/").at(-1) ?? ""}:${f.lineNumber + 1}`; };
    const spent = new Map<string, number>();
    for (const [i, id] of (p.samples ?? []).entries()) {
      const own = node.get(id)!.callFrame.functionName;
      if (own === "(idle)") continue;
      const path: string[] = [];
      for (let at: number | undefined = id; at !== undefined && path.length < 7; at = above.get(at)) if (node.get(at)!.callFrame.functionName !== "(root)") path.push(named(at));
      const key = path.join(" < ");
      spent.set(key, (spent.get(key) ?? 0) + (p.timeDeltas?.[i + 1] ?? p.timeDeltas?.[i] ?? 0) / 1_000);
    }
    return [...spent].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, ms]) => `${Math.round(ms)} ms ${k}`).join("\n    ");
  };
  const signsSeen = new Set<string>();
  const step = async (name: string, act: () => Promise<unknown>, o: StepOptions = {}): Promise<void> => {
    const id = `${letter}${String(++n).padStart(2, "0")}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48)}`;
    const consoleAt = cdp.console.length;
    const t0 = Date.now();
    await page(ARM).catch(() => undefined);
    const profile = await profiled().catch(() => async () => undefined);
    let failed: unknown;
    try {
      await act();
      const acted = Date.now() - t0;
      await sleep(60);
      await picture(`${id}-1`).catch((e: unknown) => say(`${id}: no picture (${why(e)})`));
      for (let i = 0; i < (o.film ?? 0); i++) { await sleep(o.settle ?? 700); await picture(`${id}-f${String(i + 1).padStart(2, "0")}`).catch(() => undefined); }
      if (o.done !== undefined) await o.done();
      if ((o.film ?? 0) === 0) await sleep(o.settle ?? 700);
      await picture(`${id}-2`).catch(() => undefined);
      const did = await profile();
      const m = JSON.parse(await page<string>(READ).catch(() => "null") ?? "null") as { first: number | null; input: boolean; shifts: { at: number; v: number; own: boolean; of: string[] }[]; gap: number; gapAt: number; long: unknown[]; idle: number; idleAt: number; from: string; hidden: string; seen: string[] } | null;
      if (m === null) { say(`${id}: the window's document was replaced during the step (acted in ${acted} ms)`); if (o.moves !== true) finding(id, "the window's document was replaced"); }
      else {
        const loud = m.shifts.filter((x) => !x.own && x.v >= 0.01);
        say(`${id}: answered in ${m.first ?? "-"} ms; still for ${m.gap} ms at ${m.gapAt}; shifts ${m.shifts.length} (${m.shifts.reduce((a, x) => a + x.v, 0).toFixed(3)}); ${m.seen.join(" | ")}`);
        if (m.input && o.quiet !== true && (m.first === null || m.first > 200)) finding(id, m.first === null ? "nothing in the window changed after the press" : `the window answered the press after ${m.first} ms`);
        if (m.gap > 2_000) say(`${id}: stood still, the step began ${m.from}; its clock stopped for at most ${m.idle} ms (at ${m.idleAt}), the page is ${m.hidden}, long tasks ${JSON.stringify(m.long)}`);
        if (m.gap > 400 && did !== undefined) say(`${id}: what held the page:\n    ${heldBy(did)}`);
        // A sign no named font has is looked for in all fonts of the computer (Windows), which holds the page: so the signs on the screen that weren't there before.
        const signs = [...new Set((await page<string>("document.body.innerText + [...document.querySelectorAll('[placeholder]')].map((e) => e.getAttribute('placeholder')).join('')").catch(() => "")).match(/[^\u0000-\u00ff]/gu) ?? [])];
        const fresh = signs.filter((x) => !signsSeen.has(x));
        for (const x of fresh) signsSeen.add(x);
        if (m.gap > 250 && fresh.length > 0) say(`${id}: signs on the screen for the first time: ${fresh.map((x) => `${x} U+${x.codePointAt(0)!.toString(16)}`).join(", ")}`);
        if (m.gap > 400) finding(id, `the window stood still for ${m.gap} ms (at ${m.gapAt} ms)`);
        if (o.moves !== true) for (const x of loud.slice(0, 4)) finding(id, `moved by itself at ${x.at} ms (${x.v}): ${x.of.join("; ")}`);
      }
      const words = (await page<string>(SEEN_WORDS).catch(() => "")).split("\n").filter((l) => TECHNICAL.test(l));
      for (const w of [...new Set(words)].slice(0, 5)) finding(id, `the program's own words on screen: "${w.slice(0, 160)}"`);
      const bad = cdp.console.slice(consoleAt).filter((c) => /exception|error/.test(c.level) && !/favicon|DevTools/.test(c.text));
      for (const c of [...new Map(bad.map((b) => [b.text.slice(0, 80), b])).values()].slice(0, 4)) finding(id, `an error in the window's console (${c.level}): ${c.text.replace(/\s+/g, " ").slice(0, 220)}`);
    } catch (e) { failed = e; await profile().catch(() => undefined); }
    if (failed !== undefined) { await picture(`${id}-failed`).catch(() => undefined); say(`${id}: NOT DONE: ${why(failed)}`); say(`  buttons: ${await page<string>("[...document.querySelectorAll('button, [role=menuitem], [role=menuitemradio]')].filter((b) => b.getBoundingClientRect().width > 0).slice(0, 70).map((b) => (b.getAttribute('aria-label') || (b.innerText || '').trim()).slice(0, 34)).join(' | ')").catch(() => "?")}`); throw failed; }
  };
  // How long a program takes to start on this machine by itself (Windows, 2026-12-25: each of the engine's git reads took seconds there), with everything a person's
  // shell has and with the few variables the engine gives its reads.
  const programs = (): string => {
    const few = Object.fromEntries(["PATH", "HOME", "USER", "TMPDIR", "SYSTEMROOT"].flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]!]])));
    const quiet = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
    const time = (what: string, cmd: string, args: string[], env: Record<string, string | undefined>, cwd?: string) => { const t = performance.now(); const r = spawnSync(cmd, args, { env: env as NodeJS.ProcessEnv, ...(cwd === undefined ? {} : { cwd }), timeout: 30_000 }); return `${what} ${Math.round(performance.now() - t)} ms${r.status === 0 ? "" : ` (ended ${r.status})`}`; };
    return [
      time("cmd", "cmd.exe", ["/c", "exit", "0"], process.env),
      time("git --version", "git", ["--version"], process.env),
      time("git rev-parse", "git", ["rev-parse", "HEAD"], { ...process.env, ...quiet }, web),
      time("the same with few variables", "git", ["rev-parse", "HEAD"], { ...few, ...quiet }, web),
    ].join(", ");
  };
  // The same program all the time beside the day's work, so the engine's slow moments (its `[git]` lines have their time) stand beside what the machine takes in them.
  // One alone, then six at once, in turn: the engine starts several together.
  const beside: { at: number; ms: number; together: boolean }[] = [];
  let sampling = process.platform === "win32";
  const gitOnce = () => new Promise<void>((done) => { const p = spawn("git", ["rev-parse", "HEAD"], { cwd: web, stdio: ["ignore", "pipe", "ignore"] }); p.stdout.resume(); p.on("close", () => done()); p.on("error", () => done()); });
  if (sampling) void (async () => {
    await sleep(3_000); // (The folder it asks about is made below.)
    for (let together = false; sampling; together = !together, await sleep(1_500)) {
      const at = Date.now(), t = performance.now();
      await Promise.all(Array.from({ length: together ? 6 : 1 }, gitOnce));
      beside.push({ at, ms: Math.round(performance.now() - t), together });
    }
  })();
  const besideSaid = (): void => {
    for (const together of [false, true]) {
      const of = beside.filter((b) => b.together === together), all = of.map((b) => b.ms).sort((a, b) => a - b), slow = of.filter((b) => b.ms >= 1_000);
      if (all.length > 0) say(`git beside the work, ${together ? "six at once" : "one alone"}: ${all.length} times, half within ${all[Math.floor(all.length / 2)]} ms, the longest ${all.at(-1)} ms; over a second ${slow.length}: ${slow.slice(0, 60).map((b) => `${new Date(b.at).toISOString().slice(11, 19)} ${b.ms}`).join(", ")}`);
    }
  };
  const station = async (name: string, ms: number, fn: () => Promise<void>): Promise<void> => {
    say(`== ${name}`);
    if (process.platform === "win32") say(`programs started here, outside the engine: ${programs()}`);
    const t0 = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([fn(), new Promise<never>((_, bad) => { timer = setTimeout(() => bad(new Error(`not done within ${ms / 1000} s`)), ms); })]); say(`== ${name}: walked in ${Math.round((Date.now() - t0) / 1000)} s`); }
    catch (e) { missed.push(`${name}: ${why(e)}`); say(`NOT WALKED ${name}: ${why(e)}`); await escape().catch(() => undefined); }
    finally { clearTimeout(timer); }
  };

  // -------------------------------------------------------------------------------------------------------------------------------
  // The person's folders.
  const git = (dir: string, ...args: string[]) => { const r = spawnSync("git", ["-c", "user.name=Studio", "-c", "user.email=studio@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env: { ...process.env, HOME: userHome, GIT_CONFIG_NOSYSTEM: "1" }, encoding: "utf8" }); if (r.status !== 0) say(`git ${args[0]}: ${(r.stderr ?? "").trim().slice(0, 160)}`); };
  const folder = (name: string, files: Record<string, string>): string => {
    const dir = join(userHome, "work", name);
    for (const [rel, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); }
    git(dir, "init", "-q", "-b", "main"); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", `Start ${name}`);
    return realpathSync(dir);
  };
  const parts = Array.from({ length: 24 }, (_, i) => `part-${String(i + 1).padStart(2, "0")}`);
  const web = folder("web-app", {
    "package.json": `${J({ name: "web-app", private: true, type: "module", scripts: { test: "node test/cart.test.mjs" } }, null, 2)}\n`,
    "README.md": "# web-app\n\nThe shop's customer pages.\n\n- `src/cart` the cart\n- `src/auth` signing in and out\n",
    "src/cart/total.ts": "export interface Line { price: number; count: number }\n\n/** The cart's total, in cents. */\nexport function total(lines: Line[]): number {\n  let sum = 0;\n  for (const line of lines) sum += line.price;\n  return sum;\n}\n",
    "src/cart/view.ts": "import { total, type Line } from \"./total\";\n\nexport const view = (lines: Line[]) => `Total ${(total(lines) / 100).toFixed(2)}`;\n",
    "src/auth/session.ts": "export function signOut(session: { clear(): void }): string {\n  session.clear();\n  return \"/login\";\n}\n",
    "test/cart.test.mjs": "import { readFileSync } from \"node:fs\";\nconst src = readFileSync(new URL(\"../src/cart/total.ts\", import.meta.url), \"utf8\");\nconst ok = src.includes(\"line.price * line.count\");\nconsole.log(ok ? \"ok   three of the same cost three times as much\" : \"FAIL three of the same cost three times as much\\n     expected 2997, got 999\");\nconsole.log(ok ? \"1 passed, 0 failed\" : \"0 passed, 1 failed\");\nprocess.exit(ok ? 0 : 1);\n",
    ...Object.fromEntries(parts.map((p, i) => [`src/pages/${p}.ts`, `export const ${p.replace("-", "")} = {\n  title: "Page ${i + 1}",\n  order: ${i + 1},\n};\n`])),
  });
  git(web, "remote", "add", "origin", "https://github.com/example-shop/web-app.git");
  const api = folder("api-server", { "src/limiter.ts": "export const limit = 20;\n", "README.md": "# api-server\n" });
  const mobile = folder("mobile-app", { "src/screens/Settings.tsx": "export const Settings = () => null;\n", "README.md": "# mobile-app\n" });
  writeFileSync(join(ctx.root, "folder.pick"), `${web}\n`);

  // -------------------------------------------------------------------------------------------------------------------------------
  // What the model does for each thing the person asks.
  const at = (dir: string, ...p: string[]) => join(dir, ...p);
  const read = (f: string): Call => ({ tool: "Read", input: { file_path: at(web, f) } });
  /** What a session's tools answered, as the runtime wrote it down: a refusal is read there. `said` is a message of the session. */
  const toolsSaid = (said: string): void => {
    for (const p of [join(ctx.home, "sdk", "projects"), join(ctx.home, "projects")].filter((x) => existsSync(x))) for (const n of readdirSync(p).filter((x) => x.endsWith(`-${basename(web)}`))) {
      for (const f of readdirSync(join(p, n)).filter((x) => x.endsWith(".jsonl"))) {
        const lines = readFileSync(join(p, n, f), "utf8").split("\n"), from = lines.findIndex((l) => l.includes(said));
        if (from >= 0) for (const l of lines.slice(from).filter((x) => x.includes("tool_result"))) { const at = l.indexOf('"content":', l.indexOf("tool_result")); say(`a tool's answer: ${l.slice(at, at + 260)}`); }
      }
    }
  };
  /** The memory folder the engine made for a project of this walk: its name ends with the project's own. */
  const memoryOf = (dir: string): string | undefined => [join(ctx.home, "sdk", "projects"), join(ctx.home, "projects")].flatMap((p) => (existsSync(p) ? readdirSync(p).filter((n) => n.endsWith(`-${basename(dir)}`)).map((n) => join(p, n, "memory")) : [])).find((p) => existsSync(p));
  const bash = (command: string, description: string, more: object = {}): Call => ({ tool: "Bash", input: { command, description, ...more } });
  const long = (k: number) => `This is part ${k} of what I found. The page asks for the list twice, once when it opens and once when the header has settled, and the second answer replaces the first a moment later. On a fast line nobody notices; on a slow one the list is drawn, emptied and drawn again.`;
  const turns: Turn[] = [
    { phrase: "The cart shows the wrong total when I buy three of the same", title: "Cart total", rounds: [
      { think: "The total is wrong only for several of one kind, so the count is probably left out. I should read the cart's code and its test before I change anything.", text: "I’ll look at how the cart adds up.", calls: [read("src/cart/total.ts"), read("src/cart/view.ts"), { tool: "Grep", input: { pattern: "total\\(", path: web } }], pace: 30 },
      { text: "The sum takes each line’s price once and never looks at how many there are. The test should say the same.", calls: [bash("npm test", "Run the cart's test")], pace: 30 },
      { text: "It does: three of the same cost as much as one. I’ll count them in.", calls: [{ tool: "Edit", input: { file_path: at(web, "src/cart/total.ts"), old_string: "sum += line.price;", new_string: "sum += line.price * line.count;" } }], pace: 30 },
      { calls: [bash("npm test", "Run the cart's test again")], wait: 800 },
      { text: "**Fixed.** The cart left out how many of each you buy.\n\n- `src/cart/total.ts` now multiplies the price by the count.\n- The test passes: 1 passed, 0 failed.\n\nThe total on the receipt uses the same function, so it is right now too.\n\n```ts\nfor (const line of lines) sum += line.price * line.count;\n```", pace: 30 },
    ] },
    { phrase: "Go through every page and tell me which ones load their list twice", title: "Pages that load twice", rounds: (k) => k < 12
      ? { think: `Page ${k + 1} next.`, text: k % 3 === 0 ? long(k + 1) : k % 3 === 1 ? `Page ${k + 1} is fine.` : undefined, calls: [read(`src/pages/${parts[k * 2]}.ts`), read(`src/pages/${parts[k * 2 + 1]}.ts`), ...(k % 4 === 2 ? [bash("sleep 2; grep -rn order src/pages | head -20", "Look for the order of the pages")] : [])], pace: 24 }
      : k === 12 ? { text: `${Array.from({ length: 9 }, (_, i) => `**Page ${i + 1}.** ${long(i + 1)}`).join("\n\n")}\n\nThat is all of them.`, pace: 60 } : undefined },
    { phrase: "And look at the footer too", rounds: [{ text: "The footer is one file for all pages, so it loads once. Nothing to change there." }] },
    { phrase: "Only the first six pages, please", rounds: [{ text: "Then it is pages 1, 4 and 6. The others in that half load their list once." }] },
    { phrase: "Go on where you were", rounds: [{ text: "I was at the last pages.", calls: [read("src/pages/part-24.ts")] }, { text: "Page 24 loads its list once. So it stays with pages 1, 4 and 6." }] },
    { phrase: "Put a note about it on my desktop", rounds: [{ text: "I’ll write it beside your folder, so I ask you first.", calls: [{ tool: "Write", input: { file_path: join(userHome, "Desktop", "pages.txt"), content: "Pages 1, 4 and 6 load twice\n" } }] }, { text: "The note is on your desktop: `pages.txt`." }] },
    { phrase: "Set the shop up for a second language", rounds: [
      { text: "Two things decide how I do this.", calls: [{ tool: "AskUserQuestion", input: { questions: [
        { question: "Which language comes first?", header: "Language", multiSelect: false, options: [{ label: "Portuguese", description: "Most of your visitors after English" }, { label: "German", description: "The longest words, so the layout is tested too" }, { label: "Japanese", description: "Needs another typeface" }] },
        { question: "Which pages should it have on the first day?", header: "Pages", multiSelect: true, options: [{ label: "Cart and checkout", description: "What a buyer needs" }, { label: "Account", description: "Orders and addresses" }, { label: "Help", description: "Forty articles, so the most work" }] },
      ] } }] },
      { text: "Good. I’ll start with that and keep the rest in English until you say so." },
    ] },
    { phrase: "Plan how the checkout gets faster before you change anything", rounds: [
      { text: "I’ll look first and change nothing.", calls: [{ tool: "EnterPlanMode", input: {} }] },
      { calls: [read("README.md"), read("src/cart/view.ts")] },
      { calls: [{ tool: "ExitPlanMode", input: { plan: "# A faster checkout\n\n1. **Ask for the delivery prices once.** Now it is once for each line of the cart.\n2. **Show the total at once** and correct it when the prices arrive.\n3. **Load the card form last.** It is the largest part and nobody needs it in the first second.\n\nThe tests stay as they are; two new ones cover the total before and after the prices.\n\nI would do it in this order, one commit for each." } }] },
      { text: "Starting with the delivery prices.", calls: [{ tool: "TaskCreate", input: { subject: "Ask for the delivery prices once", description: "One request for the whole cart", activeForm: "Asking for the delivery prices once" } }, { tool: "TaskCreate", input: { subject: "Show the total at once", description: "Correct it when the prices arrive", activeForm: "Showing the total at once" } }, { tool: "TaskCreate", input: { subject: "Load the card form last", description: "The largest part", activeForm: "Loading the card form last" } }] },
      { calls: [{ tool: "TaskUpdate", input: { taskId: "1", status: "in_progress" } }, bash("sleep 3; ls src", "Look at the parts")] },
      { calls: [{ tool: "TaskUpdate", input: { taskId: "1", status: "completed" } }, { tool: "TaskUpdate", input: { taskId: "2", status: "in_progress" } }] },
      { text: "The first step is done. I’ll go on with the total." },
    ] },
    { phrase: "Have two helpers check the texts and the pictures", rounds: [
      { text: "Two of them, at the same time.", calls: [{ tool: "Agent", input: { description: "Check the texts", prompt: "HELPER: check the texts of every page", subagent_type: "general-purpose" } }, { tool: "Agent", input: { description: "Check the pictures", prompt: "HELPER: check the pictures of every page", subagent_type: "general-purpose" } }] },
      { text: "Both are at work. I’ll say what they found when they are back." },
    ] },
    { phrase: "HELPER: check the texts of every page", rounds: (k) => k < 4 ? { text: `Reading page ${k + 1}.`, calls: [{ tool: "Read", input: { file_path: at(web, `src/pages/${parts[k]}.ts`) } }, bash("sleep 1", "Wait for the page")] } : { text: "All texts are fine." } },
    { phrase: "HELPER: check the pictures of every page", rounds: (k) => k < 6 ? { text: `Measuring picture ${k + 1}.`, calls: [bash("sleep 2; echo 320 KB", "Measure the picture")] } : { text: "Two pictures are too large: the cart's and the start page's." } },
    { phrase: "Start the preview and leave it running", rounds: [
      { text: "It runs beside our work.", calls: [bash("i=0; while [ $i -lt 400 ]; do i=$((i+1)); echo \"page $i served\"; sleep 1; done", "Serve the preview", { run_in_background: true })] },
      { text: "The preview is running. Tell me when you want it stopped." },
    ] },
    { phrase: "Remember when the shop is closed", title: "The shop's hours", rounds: (k) => k === 0
      ? { text: "I'll keep that.", calls: [{ tool: "Write", input: { file_path: join(memoryOf(web) ?? join(web, "no-memory-folder"), "MEMORY.md"), content: `- ${NOTE}\n` } }] }
      : k === 1 ? { calls: [{ tool: "Read", input: { file_path: join(memoryOf(web) ?? join(web, "no-memory-folder"), "MEMORY.md") } }] } : { text: "I have it written down." } },
    { phrase: "Note the hours in the code and check them before each commit", rounds: [
      { text: "Two small files.", calls: [{ tool: "Write", input: { file_path: at(web, "src/hours.ts"), content: "export const closed = \"first Monday\";\n" } }] },
      { calls: [{ tool: "Write", input: { file_path: at(web, ".git/info/attributes"), content: "*.ts text\n" } }] },
      { calls: [{ tool: "Write", input: { file_path: at(web, ".git/hooks/pre-commit"), content: "#!/bin/sh\nexit 0\n" } }] },
      { text: "The hours are in the code. The check before each commit is yours to decide." },
    ] },
    { phrase: "Can I come by next week", title: "A visit", rounds: [{ text: "Yes, on any day but the first Monday." }] },
    { phrase: "What does the limiter do", title: "The limiter", rounds: [{ text: "It lets twenty requests through in a second and turns the rest away.", pace: 20 }] },
    { phrase: "Write a long history of the shop", title: "History of the shop", rounds: [{ text: Array.from({ length: 60 }, (_, i) => `**Year ${i + 1}.** ${long(i + 1)}`).join("\n\n"), pace: 40 }] },
    { phrase: "Count the screens slowly", title: "Screens counted", rounds: (k) => k < 40 ? { text: `Screen ${k + 1}.`, calls: [bash("sleep 3; echo one more", `Count screen ${k + 1}`)] } : undefined },
    { phrase: "What is on these pictures", rounds: [{ text: "The first is the cart with three lamps in it, the second the page after paying. The file lists last week’s orders." }] },
    { phrase: "Is the shop reachable", title: "Is the shop reachable", rounds: [{ text: "Yes, it answers." }] },
    { phrase: "Try it once more now", rounds: [{ text: "It answers again, as before." }] },
    // The long conversation: many short exchanges, as weeks of work leave them.
    { phrase: "5: the page after it", title: "Weeks of notes", rounds: [{ text: Array.from({ length: 5 }, (_, i) => `**${i + 1}.** ${long(i + 1)}`).join("\n\n"), pace: 0 }] },
    { phrase: "Note number", title: "Weeks of notes", rounds: [{ text: "Written down.", calls: [read("README.md")], pace: 0 }, { text: "It fits with the note before it: the cart, the account and the help pages each have a list of their own, and none of them waits for the others.", pace: 0 }] },
  ];

  // The model takes the port the engine's settings already name.
  const port = Number(new URL(ctx.fake.url).port);
  ctx.fake.close();
  const model: WalkModel = await until("the model's port", 15_000, () => { try { return startWalkModel(port, () => turns, say); } catch { return undefined; } }, 500);
  seam("MOSS_TEST_MAIN_FRONT_FILE", "front");
  seam("MOSS_TEST_APPEARANCE_FILE", "light");
  seam("MOSS_TEST_WINDOW_SIZE_FILE", "1440x900");
  const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? "Studio";
  const starts: { prompt: string; at: number; given?: number }[] = [];
  const start = async (dir: string, prompt: string): Promise<string> => {
    const s: (typeof starts)[number] = { prompt, at: Date.now() };
    starts.push(s);
    const r = await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/work/${basename(dir)}`, model: MODEL, prompt }, 60_000);
    s.given = Date.now();
    return r.session;
  };
  /** How long each session took from being asked for to its first request to the model. */
  const startsSaid = (): void => { for (const x of starts) { const a = model.asked().find((q) => q.kind === "turn" && q.said !== "" && q.at >= x.at && x.prompt.includes(q.said)); say(`a session's start: ${a === undefined ? "no request" : `${a.at - x.at} ms`} to its first request, the call itself ${(x.given ?? x.at) - x.at} ms ("${x.prompt.slice(0, 40)}")`); } };
  const status = async (id: string) => (await rpc.request<{ session: { status?: string } }>("session.get", { id })).session.status;
  const ended = (id: string, ms = 120_000) => until(`the end of ${id}'s turn`, ms, async () => ((await status(id)) === "idle" ? true : undefined), 300);
  const row = (id: string) => `.cl-sidebar__row[data-session="${id}"]`;
  const openRow = async (id: string) => { const c = await cdp.sessionRowCenter(await tree(), id); if (c === undefined) throw new Error(`no row for ${id}`); await cdp.click(await tree(), c.x, c.y); };
  /** Pictures as a person's clipboard gives them, from pictures of this walk. */
  const paste = async (files: { name: string; type: string; data: Buffer }[], sel = ".cl-composer__field") => page(`(() => { const d = new DataTransfer(); ${J(files.map((f) => ({ name: f.name, type: f.type, data: f.data.toString("base64") })))}.forEach((f) => d.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, { type: f.type }))); const e = document.querySelector(${J(sel)}); e.focus(); e.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: d })); return true; })()`);
  /** The words written, then sent with Enter. */
  const ask = async (text: string, pace = 8) => { await press(".cl-composer__field"); await type(text, pace); await send(); };
  /** Says yes to the card there is, when one comes within `ms`. */
  const allow = async (ms = 20_000): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      for (const d of (await cdp.documents()).filter((x) => x.url.startsWith("moss-sealed://card/"))) for (const l of ["=Allow once", "=Approve", "=Allow", "Allow once"]) { const c = await cdp.centerOf(d.session, "button", l).catch(() => undefined); if (c !== undefined) {
        await cdp.click(d.session, c.x, c.y);
        // A press just after the card came doesn't count: it is pressed again while it stands.
        await sleep(1200);
        if ((await cdp.centerOf(d.session, "button", l).catch(() => undefined)) === undefined) return true;
      } }
      await sleep(250);
    }
    return false;
  };

  // The guide, by hand in the morning part and passed over in the others.
  const plugin = "moss/model-anthropic";
  if (PART === "morning") {
    await station("the first start", 240_000, async () => {
      await until("the setup guide", 90_000, async () => ((await has("[data-moss-welcome-step]")) ? true : undefined));
      await step("The app opened for the first time", async () => undefined, { settle: 1500, quiet: true });
      await step("I'm new", () => press("[data-moss-welcome=begin]"), { moves: true, done: () => wait("[data-moss-provider]", undefined, 60_000) });
      await step("Anthropic chosen", () => press(`[data-moss-open="${plugin}"]`));
      const terms = `[data-moss-terms="${plugin}"]`;
      if (await has(terms)) await step("Terms ticked", () => press(terms));
      await step("Key written", async () => { await press(`[data-moss-key="${plugin}#0"]`); await cdp.send("Input.insertText", { text: ctx.dummyKey }, await tree()); });
      await step("Key saved", () => press(`[data-moss-save="${plugin}#0"]`), { done: () => wait(`[data-moss-auth="${plugin}#0"] .moss-page__ok`, undefined, 30_000) });
      await step("Next to the model", () => press("[data-moss-welcome=next]"), { moves: true });
      await step("Next to the shard", () => press("[data-moss-welcome=next]"), { moves: true });
      await step("Use this shard", async () => { await press("[data-moss-welcome=start]"); }, { moves: true, film: 4, settle: 400 });
    });
    guided = true; treeSession = undefined;
  } else {
    const auth = await until("the sign-in's door", 90_000, async () => rpc.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin }).catch(() => undefined), 500);
    await rpc.request("plugin.auth.signIn", { id: plugin, index: auth.auth.find((a) => a.method === "api-key")!.index, key: ctx.dummyKey });
    await tree();
    // The setup guide goes, as a person passes over it; it may come a moment after the window, and nothing is walked under it.
    const guide = async () => { for (const d of await cdp.documents()) if (await cdp.evaluate(d.session, "[...document.querySelectorAll('[data-moss-welcome-step]')].some((e) => e.getBoundingClientRect().width > 0)").catch(() => false) === true) return d.session; return undefined; };
    let clear = 0;
    await until("the setup guide passed over", 60_000, async () => {
      const at = await guide();
      if (at === undefined) return ++clear >= 6 ? true : undefined;
      clear = 0;
      for (const sel of ["[data-moss-welcome=skip]", "[data-moss-welcome=begin]"]) { const c = await cdp.centerOf(at, sel).catch(() => undefined); if (c !== undefined) { await cdp.click(at, c.x, c.y).catch(() => undefined); break; } }
      return undefined;
    }, 700);
    treeSession = undefined;
    await sleep(1500);
  }

  if (PART === "morning") await morning();
  if (PART === "several") await several();
  if (PART === "breaks") await breaks();

  model.stop();
  sampling = false;
  besideSaid();
  startsSaid();
  say(`${n} steps, ${findings} findings; not walked: ${missed.join("; ") || "none"}`);
  if (missed.length > 0) throw new Error(`stations not walked: ${missed.join("; ")}`);

  // -------------------------------------------------------------------------------------------------------------------------------
  async function morning(): Promise<void> {
    await station("a folder opened and the first session", 240_000, async () => {
      await step("New session", () => press(".cl-sidebar__action", "New session"), { moves: true, done: () => wait(".cv-start__field") });
      await step("The folder's menu", () => press("[data-start=folder]"));
      const pick = await page<string>("[...document.querySelectorAll('.cv-start__menu [role^=menuitem], .cv-start__menu button')].map((e) => e.innerText.replace(/\\n/g, ' ')).join(' | ')");
      say(`the folder's menu: ${pick}`);
      await step("The folder chosen", async () => { for (const t of ["Choose a folder", "Open a folder", "Other folder", "folder…"]) if (await has(".cv-start__menu [role^=menuitem], .cv-start__menu button", t)) return press(".cv-start__menu [role^=menuitem], .cv-start__menu button", t); throw new Error("no row that chooses a folder"); });
      await step("The first message written", async () => { await press(".cv-start__field"); await type("The cart shows the wrong total when I buy three of the same", 14); });
      await step("Sent", send, { moves: true, film: 14, settle: 700 });
      // The first command after MOSS's setup on Windows waits for the sandbox's one-time work on the person's home (17 to 41 s on GitHub's machines); said each time.
      const askedAt = Date.now();
      await step("The edit allowed", async () => { if (!(await allow(120_000))) throw new Error("no card asked for the edit"); }, { film: 5, settle: 500, quiet: true });
      say(`the first session's edit was allowed ${Math.round((Date.now() - askedAt) / 1000)} s after it was asked for`);
      await idle();
      await step("The first turn over", async () => undefined, { quiet: true, settle: 1200 });
    });
    await station("a failing command and an edit opened", 120_000, async () => {
      const rows = await page<string>("[...document.querySelectorAll('.cl-conv-tools__summary')].map((e) => e.innerText.replace(/\\n/g, ' ')).join(' | ')");
      say(`the rounds' rows: ${rows}`);
      await step("The last round opened", () => page("(() => { const e = [...document.querySelectorAll('.cl-conv-tools__summary[aria-expanded=false]')].pop(); e.scrollIntoView({ block: 'center' }); return true; })()").then(async () => { const c = await page<[number, number]>("(() => { const b = [...document.querySelectorAll('.cl-conv-tools__summary[aria-expanded=false]')].pop().getBoundingClientRect(); return [b.left + 20, b.top + b.height / 2]; })()"); await cdp.click(await tree(), c[0], c[1]); }));
      if (await has(".cl-conv-call__toggle")) await step("One step in it opened", () => press(".cl-conv-call__toggle"));
    });
    await station("a long run: reading up, writing, queueing, stopping", 420_000, async () => {
      await step("A long piece of work asked", () => ask("Go through every page and tell me which ones load their list twice"), { film: 8, settle: 900 });
      await step("Scrolled up while it works", async () => { for (let i = 0; i < 6; i++) { await wheel(-260); await sleep(60); } }, { film: 4, settle: 900, quiet: true });
      const place = () => page<number>("Math.round(document.querySelector('.cl-conv__viewport').scrollTop)");
      const was = await place(); await sleep(3000); const now = await place();
      say(`read up: the place was ${was}, three seconds later ${now}`);
      if (Math.abs(was - now) > 4) finding("A reading up", `the text went away under the reader: ${was} to ${now} in 3 s`);
      if (await has(".cl-conv__jump")) await step("Down again", () => press(".cl-conv__jump"), { settle: 1200 });
      else finding("A reading up", "no way down was offered while reading up");
      await step("Written while it works", async () => { await press(".cl-composer__field"); await type("And look at the footer too", 40); }, { settle: 300 });
      await step("Sent while it works", send, { film: 3, settle: 700 });
      await step("A second one waits", async () => { await type("Only the first six pages, please", 20); await send(); }, { film: 2, settle: 700 });
      say(`waiting rows: ${await page<string>("[...document.querySelectorAll('[class*=cl-composer__wait]')].map((e) => e.className + ': ' + e.innerText.replace(/\\n/g, ' ')).slice(0, 8).join(' | ')")}`);
      if (await has(".cl-composer__waits-do", "Edit")) await step("The waiting message taken to edit", () => press(".cl-composer__waits-do", "Edit"), { settle: 700 });
      await step("Stopped", async () => { if (await has(".cl-composer__stop")) await press(".cl-composer__stop"); else await escape(); }, { film: 4, settle: 800 });
      say(`the box after the stop holds: ${J(await page<string>("document.querySelector('.cl-composer__field').value"))}`);
      await idle(60_000);
      await step("After the stop", async () => undefined, { quiet: true });
      await page("(() => { const f = document.querySelector('.cl-composer__field'); f.focus(); f.select(); return true; })()");
      await key("Backspace", 8);
      await step("Going on", () => ask("Go on where you were"), { film: 4, settle: 800 });
      await idle();
    });
    await station("a permission card", 120_000, async () => {
      await step("Something that needs a yes", () => ask("Put a note about it on my desktop"), { done: () => until("the card", 40_000, async () => ((await cdp.documents()).some((d) => d.url.startsWith("moss-sealed://card/")) ? true : undefined)), settle: 1800 });
      say(`the card's buttons: ${(await Promise.all((await cdp.documents()).filter((d) => d.url.startsWith("moss-sealed://card/")).map((d) => cdp.evaluate(d.session, "[...document.querySelectorAll('button')].map((b) => b.innerText.trim() || b.getAttribute('aria-label')).join(',')").catch(() => "?")))).join(" | ")}`);
      await step("The card answered", async () => { if (!(await allow())) throw new Error("the card has no Allow"); }, { film: 4, settle: 600, quiet: true });
      await idle();
      await step("After the card", async () => undefined, { quiet: true });
    });
    await station("a question", 120_000, async () => {
      await step("Something it has to ask about", () => ask("Set the shop up for a second language"), { done: () => wait(".cl-conv-ask, .cl-conv-question", undefined, 40_000), settle: 1500 });
      const option = ".cl-conv-ask__option, .cl-conv-question__option";
      await step("An answer chosen", () => press(option, "Portuguese"), { settle: 900 });
      if (await has(option, "Cart and checkout")) { await step("Two of the second", async () => { await press(option, "Cart and checkout"); await sleep(200); await press(option, "Account"); }); }
      say(`the question's buttons: ${await page<string>("[...document.querySelectorAll('.cl-conv-ask button, .cl-conv-question button')].map((b) => (b.getAttribute('aria-label') || b.innerText).replace(/\\n/g, ' ').slice(0, 40)).join(' | ')")}`);
      await step("The answers sent", async () => { for (const t of ["Submit", "Send", "Done", "Next", "Continue"]) if (await has(".cl-conv-ask button, .cl-conv-question button", t)) return press(".cl-conv-ask button, .cl-conv-question button", t); await enter(); }, { film: 3, settle: 700 });
      await idle(40_000);
    });
    await station("a plan", 180_000, async () => {
      await step("A plan asked for", () => ask("Plan how the checkout gets faster before you change anything"), { film: 6, settle: 1000 });
      say(`the plan's buttons: ${await page<string>("[...document.querySelectorAll('.cl-conv button')].slice(-14).map((b) => (b.getAttribute('aria-label') || b.innerText).replace(/\\n/g, ' ').slice(0, 40)).join(' | ')")}; sealed: ${(await cdp.documents()).filter((d) => d.url.startsWith("moss-sealed://card/")).length}`);
      await step("The plan accepted", async () => { if (await has(".cl-conv-plan button", "Start")) return press(".cl-conv-plan button", "Start"); if (!(await allow(8_000))) throw new Error("the plan has no yes"); }, { film: 8, settle: 900, quiet: true });
      await idle(60_000);
      await step("After the plan", async () => undefined, { quiet: true });
    });
    await station("helpers and a command beside the work", 240_000, async () => {
      await step("Two helpers", () => ask("Have two helpers check the texts and the pictures"), { film: 8, settle: 1200 });
      await idle(90_000);
      await step("The helpers at work", async () => undefined, { quiet: true });
      await step("A command left running", () => ask("Start the preview and leave it running"), { film: 4, settle: 1000 });
      await idle(60_000).catch((e: unknown) => finding("A background command", `the turn did not end while the command runs (${why(e)})`));
      await step("It runs beside the finished turn", async () => undefined, { quiet: true, settle: 2500 });
    });
    // The agent keeps a note in the project's memory, and a session after it is given the note (on Windows no project had such a folder until 2026-12-25).
    await station("a note it keeps", 180_000, async () => {
      const kept = await start(web, "Remember when the shop is closed"); await sleep(1500); await openRow(kept).catch(() => undefined);
      await ended(kept, 90_000);
      await step("A note kept", async () => undefined, { quiet: true });
      toolsSaid("Remember when the shop is closed");
      const folder = memoryOf(web), file = folder === undefined ? undefined : join(folder, "MEMORY.md");
      say(`the project's memory folder: ${folder?.split(/[\\/]/).slice(-2).join("/") ?? "none"}`);
      if (file === undefined || !existsSync(file) || !readFileSync(file, "utf8").includes(NOTE)) throw new Error("the note isn't in the project's memory folder");
      const later = await start(web, "Can I come by next week"); await ended(later, 90_000);
      if (!model.asked().some((a) => a.kind === "turn" && a.said === "Can I come by next week" && a.note)) throw new Error("the session after it wasn't given the note");
      say("the note was written, read, and given to the session after it");
    });
    // At the ordinary level a file of the project and one in `.git` are each asked about; the one in `.git` is denied and stays unwritten, on Windows as on the Mac.
    // A hook of the repository isn't asked about: MOSS keeps that folder closed.
    // (Where edits are allowed MOSS lets the agent write both without a word, on every system.)
    await station("a file in .git", 180_000, async () => {
      const cards = async () => (await cdp.documents()).filter((d) => d.url.startsWith("moss-sealed://card/"));
      const words = async () => (await Promise.all((await cards()).map((d) => cdp.evaluate(d.session, "document.body.innerText").catch(() => "")))).map(String).join(" / ").replace(/\s+/g, " ");
      await step("Two files asked for", () => ask("Note the hours in the code and check them before each commit"), { film: 2, settle: 1500 });
      await until("the card for the project's file", 60_000, async () => ((await words()).includes("hours.ts") ? true : undefined));
      if (!(await allow(20_000))) throw new Error("the project's file has no yes");
      await until("the card for the file in .git", 60_000, async () => ((await words()).includes("attributes") ? true : undefined)).catch((e: unknown) => { toolsSaid("Note the hours in the code"); throw e; });
      say(`the card says: ${(await words()).slice(0, 300)}`);
      await sleep(1500);
      await step("A card for .git", async () => undefined, { quiet: true });
      await step("Denied", async () => { for (const d of await cards()) { const c = await cdp.centerOf(d.session, "button", "=Deny").catch(() => undefined); if (c !== undefined) { await cdp.click(d.session, c.x, c.y); return; } } throw new Error("the card has no Deny"); }, { settle: 1500, quiet: true });
      await idle(60_000);
      toolsSaid("Note the hours in the code");
      if (!existsSync(join(web, "src", "hours.ts"))) throw new Error("the allowed file wasn't written");
      if (existsSync(join(web, ".git", "info", "attributes"))) throw new Error("the denied file was written");
      if (existsSync(join(web, ".git", "hooks", "pre-commit"))) throw new Error("the hook was written");
      say("the project's file was written, the one in .git was asked about, denied and not written, and no hook was");
    });
    await station("dark", 60_000, async () => {
      await step("The Mac goes dark", async () => { seam("MOSS_TEST_APPEARANCE_FILE", "dark"); for (const d of await cdp.documents()) await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }, d.session).catch(() => undefined); }, { film: 4, settle: 250, quiet: true });
    });
  }

  async function several(): Promise<void> {
    const cart = await start(web, "The cart shows the wrong total when I buy three of the same"); await sleep(2000); await openRow(cart).catch(() => undefined);
    await station("while a card waits", 180_000, async () => {
      const from = Date.now();
      await until("the card", 110_000, async () => ((await cdp.documents()).some((d) => d.url.startsWith("moss-sealed://card/")) ? true : undefined));
      say(`the first session's card stood there ${Math.round((Date.now() - from) / 1000)} s later`);
      await step("A card waits", async () => undefined, { quiet: true, settle: 900 });
      await step("A command tried", async () => { await press(".cl-composer__field"); await type("/", 20); }, { settle: 600 });
      await step("And taken back", () => key("Backspace", 8), { settle: 500 });
      await step("The branch tried", async () => { const c = await cdp.centerOf(await tree(), ".cl-composer__under button[aria-label^='Branch:']"); if (c === undefined) throw new Error("no branch"); await cdp.click(await tree(), c.x, c.y); }, { settle: 700 });
      say(`the box says: ${await page<string>("document.querySelector('.cl-composer__note')?.innerText ?? '(nothing)'")}`);
      if (!(await allow(20_000))) throw new Error("the card was not answered");
    });
    await ended(cart).catch(() => undefined);
    const limiter = await start(api, "What does the limiter do"); await ended(limiter);
    const history = await start(mobile, "Write a long history of the shop");
    const count = await start(mobile, "Count the screens slowly");
    await sleep(3000);
    await station("three sessions at once", 240_000, async () => {
      await step("The first session opened", () => openRow(cart), { moves: true, film: 5, settle: 200 });
      await step("A draft begun", async () => { await press(".cl-composer__field"); await type("Half a thought about the", 20); });
      await step("To the one that writes", () => openRow(history), { moves: true, film: 6, settle: 200 });
      await step("To the one that counts", () => openRow(count), { moves: true, film: 5, settle: 200 });
      await step("Back to the first", () => openRow(cart), { moves: true, film: 5, settle: 200 });
      const kept = await page<string>("document.querySelector('.cl-composer__field').value");
      if (kept !== "Half a thought about the") finding("B the draft", `the words begun in the first session came back as ${J(kept)}`);
      await step("To the limiter and at once back", async () => { await openRow(limiter); await sleep(80); await openRow(history); await sleep(80); await openRow(cart); }, { moves: true, film: 4, settle: 250 });
      await step("A tab pressed", () => press(".cl-tab:not(.cl-tab--start) .cl-tab__main, .cl-tab:not(.cl-tab--start)", undefined), { moves: true, film: 3, settle: 250 });
      await step("The canvas", () => press("button.cl-tab--start"), { moves: true, film: 4, settle: 400 });
      await step("Back", () => press("button[aria-label=Back]"), { moves: true, film: 2, settle: 300 });
      await step("Forward", () => press("button[aria-label=Forward]"), { moves: true, film: 2, settle: 300 });
      await openRow(cart); await sleep(800);
    });
    await station("the side panel", 300_000, async () => {
      const labels = await page<string[]>("[...document.querySelectorAll('button.cl-panel-toggle')].map((b) => b.getAttribute('aria-label') || '')");
      say(`the panel's buttons: ${labels.join(", ")}`);
      for (const l of ["Files", "Changes", "Terminal", "Browser", "Session"]) {
        const sel = `button.cl-panel-toggle[aria-label=${J(l)}]`;
        if (!(await has(sel))) { say(`no ${l} button now (${(await page<string[]>("[...document.querySelectorAll('button.cl-panel-toggle')].map((b) => b.getAttribute('aria-label') || '')")).join(", ")})`); if (await has("button.cl-panel-toggle[aria-label=Panel][aria-pressed=true]")) { await press("button.cl-panel-toggle[aria-label=Panel][aria-pressed=true]"); await sleep(700); } }
        await step(`${l} opened`, () => press(sel), { moves: true, film: 5, settle: 250 });
        if (l === "Files") { await step("A folder in it", () => press(".cl-files__folder, .cl-files [aria-expanded=false], .cl-files__row", "src").catch(() => press("[class*=cl-files]", "src")), { settle: 900 }).catch(() => undefined); await step("A file in it", () => press(".cl-files__row[data-type=file]", undefined, 5_000), { film: 2, settle: 500 }).catch(() => undefined); }
        if (l === "Terminal") { await step("A command in it", async () => { await sleep(1500); await press(".cl-term__screen, .cl-term"); await type("ls -la && git status", 15); await enter(); }, { film: 3, settle: 500, quiet: true }).catch(() => undefined); }
      }
      await step("The panel closed", async () => { if (await has("button.cl-panel-toggle[aria-label=Panel][aria-pressed=true]")) await press("button.cl-panel-toggle[aria-label=Panel][aria-pressed=true]"); else await press("button.cl-panel-toggle[aria-pressed=true]"); }, { moves: true, film: 2, settle: 250 });
    });
    await station("search", 120_000, async () => {
      await step("Search opened", () => press(".cl-sidebar__action", "Search"), { film: 2, settle: 250, done: () => wait(".cl-search__field") });
      await step("A word said long ago", () => type("receipt", 60), { film: 4, settle: 300 });
      await step("Its first result", enter, { moves: true, film: 4, settle: 300 });
      await step("Search with a key", () => key("k", 75, process.platform === "darwin" ? 4 : 2), { settle: 500 });
      if (await has(".cl-search__field")) { await step("Nothing found", () => type("zzqx", 40), { settle: 1500 }); await step("Search closed", escape, { settle: 400 }); }
      else finding("B search", "Command K opened nothing");
      await openRow(cart); await sleep(700);
    });
    await station("commands with /", 150_000, async () => {
      await page("(() => { const f = document.querySelector('.cl-composer__field'); f.focus(); f.select(); return true; })()"); await key("Backspace", 8);
      await step("/ written", async () => { await press(".cl-composer__field"); await type("/"); }, { film: 3, settle: 300 });
      say(`the commands: ${await page<string>("[...document.querySelectorAll('.cl-slash__row')].map((e) => e.innerText.replace(/\\n/g, ' · ')).join(' | ').slice(0, 1800)")}`);
      await step("Narrowed", () => type("con", 60), { settle: 600 });
      await step("One that doesn't exist", () => type("zz", 60), { settle: 600 });
      await step("Closed with Escape", escape, { settle: 400 });
      await page("(() => { const f = document.querySelector('.cl-composer__field'); f.focus(); f.select(); return true; })()"); await key("Backspace", 8);
      await step("/context", async () => { await type("/context", 30); await sleep(300); await press(".cl-slash__row"); }, { film: 3, settle: 700 });
      await escape();
      await page("(() => { const f = document.querySelector('.cl-composer__field'); if (!f) return true; f.focus(); f.select(); return true; })()"); await key("Backspace", 8);
    });
    await station("pictures and files", 150_000, async () => {
      const { readdirSync } = await import("node:fs");
      const shots = readdirSync(OUT).filter((f) => f.endsWith("-2.jpg")).slice(0, 2).map((f, i) => ({ name: `page-${i + 1}.jpg`, type: "image/jpeg", data: readFileSync(join(OUT, f)) }));
      await page("window.__walkFine = true");
      await step("Two pictures and a file pasted", () => paste([...shots, { name: "orders.csv", type: "text/csv", data: Buffer.from("order,total\n1,29.97\n2,12.00\n") }]), { settle: 1500, quiet: true });
      const covered = await page<number>("(() => { const v = document.querySelector('.cl-conv__viewport'); return Math.round(v.scrollHeight - v.clientHeight - v.scrollTop); })()");
      await page("window.__walkFine = false");
      if (covered > 48) finding("B pictures in the box", `the box that grew covers the end of the conversation: ${covered} points`);
      await step("Words with them", () => type("What is on these pictures", 15));
      await step("Sent with pictures", send, { film: 4, settle: 700 });
      await idle();
      const below = await page<number>("(() => { const v = document.querySelector('.cl-conv__viewport'); return Math.round(v.scrollHeight - v.clientHeight - v.scrollTop); })()");
      if (below > 48) finding("B sent with pictures", `what was sent and its answer aren't in sight: ${below} points further down`);
      if (await has(".cl-conv-user__thumb")) await step("A sent picture opened", () => press(".cl-conv-user__thumb"), { film: 1, settle: 700 });
      await escape();
    });
    await station("branch, worktree and a pull request", 240_000, async () => {
      const pill = ".cl-composer__under button[aria-label^='Branch:']";
      await step("The branch's menu", () => press(pill), { settle: 900 });
      await step("Its branches", () => press("[role^=menuitem]", "Switch branch"), { settle: 700 });
      await step("A new branch named", () => type("fix/cart-total", 30), { settle: 700 });
      await step("Made", async () => { if (await has("[role^=menuitem]", "New branch")) await press("[role^=menuitem]", "New branch"); else await enter(); }, { film: 3, settle: 700 });
      say(`the branch says ${await page<string>(`document.querySelector(${J(pill)})?.getAttribute('aria-label') ?? '(none)'`)}`);
      await escape();
      await step("The session's panel with its pull request", async () => { if (await has("button.cl-panel-toggle[aria-label=Session]")) await press("button.cl-panel-toggle[aria-label=Session]"); }, { moves: true, film: 5, settle: 1500 });
      say(`the session's panel: ${(await page<string>("(document.querySelector('.cl-session') || document.querySelector('.cl-panel'))?.innerText ?? '(none)'")).replace(/\n/g, " | ").slice(0, 900)}`);
      if (await has("button.cl-panel-toggle[aria-label=Session][aria-pressed=true]")) await press("button.cl-panel-toggle[aria-label=Session][aria-pressed=true]");
      await step("A new session in a worktree", () => press(".cl-sidebar__action", "New session"), { moves: true, done: () => wait("[data-start=where]"), settle: 900 });
      await step("Where it works", () => press("[data-start=where]"), { settle: 600 });
      await step("A worktree of its own", () => press("[role^=menuitem]", "worktree"), { settle: 700 });
      await escape();
      await step("Asked there", async () => { await press(".cv-start__field"); await type("What does the limiter do", 10); await send(); }, { moves: true, film: 10, settle: 700 });
      // Watched to its end: this is where a window stood still for seventeen seconds (Windows, run 51692639663).
      const begun = Date.now();
      await step("Its session stands there", () => wait(".cl-composer__field", undefined, 90_000).then(() => undefined), { film: 3, settle: 500, quiet: true });
      say(`the session in a worktree stood there ${Date.now() - begun} ms after it was asked for`);
    });
    await station("the session's menu and a second window", 150_000, async () => {
      await step("The row's menu", async () => { const c = await cdp.sessionRowCenter(await tree(), cart); if (c === undefined) throw new Error("no row"); const s = await tree(); for (const t of ["mousePressed", "mouseReleased"]) await cdp.send("Input.dispatchMouseEvent", { type: t, x: c.x, y: c.y, button: "right", clickCount: 1 }, s); }, { settle: 700 });
      say(`its rows: ${await page<string>("[...document.querySelectorAll('[role^=menuitem]')].map((e) => e.innerText.replace(/\\n/g, ' ')).join(' | ')")}`);
      const before = new Set((await cdp.documents()).map((d) => d.session));
      await step("Its places", () => press("[role^=menuitem]", "Open in"), { settle: 700 });
      say(`the places: ${await page<string>("[...document.querySelectorAll('[role^=menuitem]')].map((e) => e.innerText.replace(/\\n/g, ' ')).join(' | ')")}`);
      await step("In a window of its own", () => press("[role^=menuitem]", "window of its own"), { film: 3, settle: 900 });
      const second = (await cdp.documents()).filter((d) => !before.has(d.session));
      say(`the second window's pages: ${second.map((d) => d.url.slice(0, 80)).join(" | ") || "none"}`);
      for (const d of second.filter((x) => cdp.frames.get(x.session)?.type === "page")) { const s = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 72 }, d.session).catch(() => undefined); if (s !== undefined) writeFileSync(join(OUT, `${letter}${n}-second-window.jpg`), Buffer.from(s.data, "base64")); }
    });
    await station("small, wide and dark", 150_000, async () => {
      treeSession = undefined;
      await openRow(history).catch(() => undefined); await sleep(700);
      for (const [name, size] of [["small", "760x620"], ["smaller", "520x600"], ["wide", "2200x1200"], ["back", "1440x900"]] as const) await step(`The window ${name}`, async () => seam("MOSS_TEST_WINDOW_SIZE_FILE", size), { moves: true, film: 2, settle: 600, quiet: true });
      seam("MOSS_TEST_WINDOW_SIZE_FILE", "760x620"); await sleep(900);
      if (await has("button.cl-panel-toggle[aria-label=Files]")) await step("Files in the small window", () => press("button.cl-panel-toggle[aria-label=Files]"), { moves: true, settle: 1200 });
      seam("MOSS_TEST_WINDOW_SIZE_FILE", "1440x900"); await sleep(900);
      await step("Dark while it writes", async () => { seam("MOSS_TEST_APPEARANCE_FILE", "dark"); for (const d of await cdp.documents()) await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }, d.session).catch(() => undefined); }, { film: 5, settle: 200, quiet: true });
    });
  }

  async function breaks(): Promise<void> {
    const line = await start(web, "Is the shop reachable"); await ended(line);
    const count = await start(mobile, "Count the screens slowly");
    await sleep(2000);
    await station("the internet gone and back", 300_000, async () => {
      await openRow(line); await sleep(1500);
      model.gone(true);
      await step("Asked without internet", () => ask("Try it once more now"), { film: 10, settle: 2500 });
      await step("The internet is back", async () => model.gone(false), { film: 10, settle: 2500, quiet: true });
      if (await has(".cl-composer__stop")) say("the turn still runs"); else say("the turn is over");
      say(`the last units: ${(await page<string>("[...document.querySelectorAll('.cl-conv__unit')].slice(-4).map((e) => e.innerText.replace(/\\n/g, ' ')).join(' || ')")).slice(0, 900)}`);
      if (await has(".cl-conv button", "Try again")) await step("Try again", () => press(".cl-conv button", "Try again"), { film: 3, settle: 700 });
    });
    await station("the engine restarted in the middle", 300_000, async () => {
      await openRow(count); await sleep(1200);
      await press(".cl-composer__field"); await type("A thought I had begun", 15);
      await step("The engine stops while it works", () => ctx.again.crashEngine(), { film: 6, settle: 1200, quiet: true });
      await step("Written and sent without an engine", async () => { await press(".cl-composer__field"); await type(" and finished", 15); await send(); }, { film: 2, settle: 1200 });
      await step("The engine is back", async () => { rpc = await ctx.again.startEngine(); }, { film: 10, settle: 1200, quiet: true, moves: true });
      treeSession = undefined;
      say(`the box holds: ${J(await page<string>("document.querySelector('.cl-composer__field')?.value ?? '(no box)'"))}`);
      say(`the last units: ${(await page<string>("[...document.querySelectorAll('.cl-conv__unit')].slice(-4).map((e) => e.innerText.replace(/\\n/g, ' ')).join(' || ')")).slice(0, 900)}`);
      await step("Some time after", async () => undefined, { quiet: true, settle: 4000 });
    });
    await station("quit and opened again", 300_000, async () => {
      await openRow(line); await sleep(900);
      if (await has("button.cl-panel-toggle[aria-label=Files]")) { await press("button.cl-panel-toggle[aria-label=Files]"); await sleep(1500); }
      await page("(() => { const f = document.querySelector('.cl-composer__field'); f.focus(); f.select(); return true; })()"); await key("Backspace", 8);
      await type("Words I had not sent", 15);
      const files = () => page<string[]>("[...document.querySelectorAll('.cl-composer__attachment')].map((e) => e.title || e.innerText.trim())");
      if (SEAMS.MOSS_TEST_PICK_FILES !== undefined) await step("A file attached to them", async () => {
        writeFileSync(SEAMS.MOSS_TEST_PICK_FILES!, `${join(web, "README.md")}\n`);
        await press("button[aria-label=Add]"); await press("[role^=menuitem]", "Add files or pictures"); await wait(".cl-composer__attachment");
      }, { quiet: true, settle: 900 });
      const box = async () => J([await page<string>("document.querySelector('.cl-composer__field')?.value ?? '(no box)'"), await files()]);
      const wrote = await box();
      await step("Its tab closed by mistake", () => press(".cl-tab[data-selected] .cl-tab__close"), { moves: true, settle: 900 });
      await openRow(line); await sleep(1500);
      const again = await box();
      say(`the closed tab opened again: ${again}`);
      if (again !== wrote) finding("C a tab closed and opened again", `its box is not as it was: before ${wrote}; after ${again}`);
      if (!(await has(".cl-panel"))) { await press("button.cl-panel-toggle[aria-label=Files]"); await sleep(1500); }
      const sight = () => page<string>("JSON.stringify({ tabs: [...document.querySelectorAll('.cl-tab')].map((e) => e.innerText.trim()), row: document.querySelector('.cl-sidebar__row[aria-current]')?.innerText, box: document.querySelector('.cl-composer__field')?.value, files: [...document.querySelectorAll('.cl-composer__attachment')].map((e) => e.title || e.innerText.trim()), panel: !!document.querySelector('.cl-panel') })");
      await step("Before quitting", async () => undefined, { quiet: true });
      // The last word is written and the app is quit at once, as one does.
      await page("(() => { const f = document.querySelector('.cl-composer__field'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); return true; })()");
      await type(" yet", 15);
      const was = await sight();
      await sleep(300); // The hand's way to the keys that quit.
      const went = await ctx.again.closeApp((p) => { if (SEAMS.MOSS_TEST_QUIT_FILE !== undefined) seam("MOSS_TEST_QUIT_FILE", "quit"); else p.kill("SIGTERM"); });
      say(`the app ${went ? "went by itself" : "had to be ended"}`);
      if (!went) finding("C quit", "the app did not go within 20 s of Quit");
      const t0 = Date.now();
      seam("MOSS_TEST_QUIT_FILE", "");
      ({ cdp, rpc } = await ctx.again.openApp()); treeSession = undefined;
      for (let i = 1; i <= 8; i++) { await picture(`${letter}${n}-opening-${i}`).catch(() => undefined); await sleep(350); }
      await tree(); say(`the window drew ${Date.now() - t0} ms after it was started`);
      seam("MOSS_TEST_WINDOW_SIZE_FILE", "1440x900 "); await sleep(3500);
      const now = await sight();
      say(`before: ${was}`); say(`after:  ${now}`);
      if (was !== now) finding("C opened again", `not as it was: before ${was}; after ${now}`);
      await step("Opened again", async () => undefined, { quiet: true, settle: 1500 });
    });
    await station("a very long conversation", 1_500_000, async () => {
      const id = await start(web, "Note number 1: the cart's list"); await ended(id);
      const t0 = Date.now(); let k = 1;
      const WANT = Number(process.env.WALK_LONG ?? 700);
      for (; k < WANT && Date.now() - t0 < 12 * 60_000; k++) { await rpc.request("session.send", { id, message: { text: `Note number ${k + 1}: ${k === 40 ? "the lamp with the green shade is sold out" : "the page after it is as we left it"}`, clientMessageId: randomUUID() } }, 30_000); await sleep(40); await ended(id, 60_000); }
      say(`the long conversation has ${k} exchanges (${k * 4} pieces) after ${Math.round((Date.now() - t0) / 1000)} s`);
      await step("The long conversation opened", () => openRow(id), { moves: true, film: 8, settle: 250 });
      await step("Read up, turn by turn of the wheel", async () => { for (let i = 0; i < 40; i++) { await wheel(-500); await sleep(30); } }, { film: 4, settle: 300, quiet: true, moves: true });
      // (The browser's own count of what moved by itself mixes the wheel in: while reading up, the row followed below is what counts.)
      // At the speed of a hand, over more than one page's edge: here a jump would be seen.
      // One row in view is followed frame by frame: read upwards it only ever goes down.
      // Its place is taken as each frame is painted (an observer's first word on a row is that): asked for in between, it can be one the browser hasn't put right yet, which nobody sees.
      await page(`(() => {
        const v = document.querySelector('.cl-conv__viewport'), r = { on: true, back: [], frames: 0 }; window.__readUp = r;
        let el, top;
        const choose = () => { const b = v.getBoundingClientRect(); el = [...v.querySelectorAll('.cl-conv__unit')].find((u) => { const q = u.getBoundingClientRect(); return q.top > b.top + 40 && q.top < b.top + b.height * 0.5; }); top = undefined; };
        const io = new IntersectionObserver((all) => { for (const e of all) {
          if (e.target !== el || !el.isConnected) continue;
          const t = e.boundingClientRect.top; r.frames++;
          if (top !== undefined && t < top - 2) r.back.push(Math.round(top - t));
          top = t;
          if (t > e.rootBounds.top + e.rootBounds.height * 0.7) choose();
        } }, { root: v });
        const f = () => { if (!r.on) return io.disconnect(); if (!el || !el.isConnected) choose(); io.disconnect(); if (el) io.observe(el); requestAnimationFrame(f); };
        f(); return true;
      })()`);
      await step("Read up at the speed of a hand", async () => { for (let i = 0; i < 110; i++) { await wheel(-120); await sleep(50); } }, { settle: 300, quiet: true, moves: true });
      const read = await page<{ back: number[]; frames: number }>("(() => { const r = window.__readUp; r.on = false; return { back: r.back, frames: r.frames }; })()");
      say(`read up by hand: ${read.frames} frames, the text went back ${read.back.length} times (${read.back.slice(0, 20).join(", ")})`);
      if (read.back.length > 0) finding("C reading up", `the text went back under the reader ${read.back.length} times, by up to ${Math.max(...read.back)} points`);
      await step("A long way up", async () => { for (let i = 0; i < 80; i++) { await wheel(-3000); await sleep(20); } }, { film: 4, settle: 500, quiet: true, moves: true });
      say(`far up: ${await page<string>("(() => { const v = document.querySelector('.cl-conv__viewport'); return v.scrollTop + ' of ' + v.scrollHeight + ', units ' + document.querySelectorAll('.cl-conv__unit').length + ', first ' + (document.querySelector('.cl-conv__unit')?.innerText || '').slice(0, 60); })()")}`);
      if (await has(".cl-conv__jump")) await step("Down to the end", () => press(".cl-conv__jump"), { film: 4, settle: 250 });
      await step("Written in it", async () => { await press(".cl-composer__field"); await type("Try it once more now", 30); }, { settle: 200 });
      await step("Sent in it", send, { film: 3, settle: 400 });
      await idle(60_000);
      await step("An old word searched", async () => { await press(".cl-sidebar__action", "Search"); await wait(".cl-search__field"); await type("green shade", 40); }, { film: 4, settle: 500 });
      await step("Its place opened", enter, { film: 6, settle: 500, moves: true });
      say(`the place it opened shows the word: ${await page<boolean>("[...document.querySelectorAll('.cl-conv__unit')].some((e) => { const b = e.getBoundingClientRect(); return b.bottom > 0 && b.top < innerHeight && e.innerText.includes('green shade'); })")}`);
      await openRow(id); await sleep(700);
      await step("Compacted", async () => { await press(".cl-composer__field"); await type("/compact", 30); await sleep(400); await press(".cl-slash__row"); }, { film: 6, settle: 900 });
      await idle(60_000);
      await step("After it", async () => undefined, { quiet: true, settle: 1500 });
    });
  }
}
