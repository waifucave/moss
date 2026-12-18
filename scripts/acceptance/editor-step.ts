// MOSS Editor (plugins/vscode) in the real headless app, on a coding session's tab. The editor's server is a file MOSS ships
// inside the app (`staged:server/node`, staged by the release from moss.build.json), so the panel opens with no fetch: the
// first row opens it, times the open from the press to the workbench being drawn (cold: the server starts; warm: the panel
// closed and opened again while the server runs), opens a file of the session's folder, edits it as a person does (a click on
// its name, text typed in the editor, Save) and reads the file back from disk. The second row checks the server's own folder
// is exactly what it was: the server writes nothing in the signed app (its data, extensions and logs go to the plugin's data
// folder).
//
// Runs on every runner OS (a source run stages the plugin's server first: run.ts's buildBundledPlugins). Every fact is
// printed as an evidence line, `editor <os> <fact>=<value>`; the open times are `cold_open_ms` and `warm_open_ms`.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { closeOwnPanel, fail, layerDocs, openOwnPanel, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { ensureCodingSession, FILES_FOLDER, toCodingSession } from "./ui-steps";
import { prepareStateSessions } from "./editor-state-step";
import { PANEL_CLOSE_HANG_STEP } from "./panel-close-hang-step";

export const EDITOR_OPEN_STEP = "editor: MOSS Editor opens in the coding session's panel with no fetch (the plugin has no download, its server is a file MOSS ships): the panel's frame is on the server's page for the session's folder, with no token in its address; the cold and the warm open times are printed";
export const EDITOR_EDIT_STEP = "editor: the editor's workbench is drawn in the panel, a file of the session's folder is opened in it, edited and saved, and the new text is on disk";
export const EDITOR_FOLDER_STEP = "editor: after the open, the edit and the panel's close, the editor server's own folder in MOSS's build holds the same files: the same names, sizes and SHA-256 as before it was opened";
/** MOSS's look a default, the person's own settings winning (editor-look-step.ts runs it; the name lives here so the unit lists it). */
export const EDITOR_LOOK_STEP = "editor: MOSS's look is a default and the person's own settings win: the person turns the minimap on and picks another colour theme in their own settings.json; after the app and its engine are quit and started again, both are the person's (the minimap shown, their theme drawn without MOSS's colours), a look key they didn't set keeps MOSS's value (MOSS's editor font), and their own values in their file are as they set them";
/** The person's editor state over an app restart (editor-state-step.ts runs them; the names live here so the unit lists them). */
export const EDITOR_STATE_SET_STEP = "editor: before a restart, as a person does it in the editor itself: the session's folder shows Restricted Mode and is trusted with the editor's own Trust button; a setting and a keybinding are added in the editor's own settings and keybindings files and saved; a file is left open and the side bar widened; a second folder is opened in the editor and left untrusted";
export const EDITOR_STATE_BACK_STEP = "editor: after the app and its engine are quit and started again (the window's browser storage empty, the editor's server on a new port), all of it is back with nothing done by the person: the folder is trusted (no Restricted Mode, the editor's trust page says so), the setting and the keybinding work, the file is open again (the side bar's width is logged, not held to); the second folder is still in Restricted Mode";
export const EDITOR_STATE_BACKUP_STEP = "editor: on the editor's default settings no typed work is lost over a restart: text typed in the open file is saved on its own, and text typed in a new untitled file and never saved is back after the restart in its tab, still marked unsaved, with nothing done by the person (the editor's own backup, kept in its server's user data)";
export const EDITOR_STEPS = [EDITOR_OPEN_STEP, EDITOR_EDIT_STEP, EDITOR_FOLDER_STEP, PANEL_CLOSE_HANG_STEP, EDITOR_LOOK_STEP, EDITOR_STATE_SET_STEP, EDITOR_STATE_BACK_STEP, EDITOR_STATE_BACKUP_STEP] as const;

export const PLUGIN_ID = "vscode";
export const TITLE = "MOSS Editor";
export const VIEW = `[data-view="${PLUGIN_ID}#${PLUGIN_ID}"]`;
export const EDITOR_FILE = "editor-row.txt";
export const EDITOR_MARK = "EDITOR-ROW-77";
/** The slowest a person should wait for the editor on a runner (a cold start, the server starting and the workbench loading). */
const OPEN_LIMIT_MS = 60_000;
/** How long the workbench is waited for before the row says what the frame holds (a cold start on a runner is far under this). */

export const osName = (platform: NodeJS.Platform = process.platform): string => (platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux");
export const out = (line: string): void => console.error(`editor ${osName()} ${line.replace(/\s+/g, " ").slice(0, 600)}`);

/** The unit's state, kept between its rows. */
const run: { folder?: string; before?: string; failed?: string } = {};

/** A folder's files as `<path>:<size>:<sha256>` lines, sorted: what "unchanged" is compared on. A link in it is a line of its own. */
export function listing(dir: string): string[] {
  const lines: string[] = [];
  const walk = (d: string, rel: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const r = rel === "" ? name : `${rel}/${name}`;
      const st = lstatSync(p);
      if (st.isDirectory()) { lines.push(`${r}/`); walk(p, r); }
      else if (st.isFile()) lines.push(`${r}:${st.size}:${createHash("sha256").update(readFileSync(p)).digest("hex")}`);
      else lines.push(`${r}:link-or-special`);
    }
  };
  walk(dir, "");
  return lines;
}

/** The first difference of two listings, in words, or undefined when they are the same. */
export function firstDifference(before: readonly string[], after: readonly string[]): string | undefined {
  const a = new Set(before);
  const b = new Set(after);
  const gone = before.find((l) => !b.has(l));
  const added = after.find((l) => !a.has(l));
  if (gone === undefined && added === undefined) return undefined;
  return `${gone !== undefined ? `changed or gone: ${gone.slice(0, 160)}` : ""}${gone !== undefined && added !== undefined ? "; " : ""}${added !== undefined ? `new or changed: ${added.slice(0, 160)}` : ""} (${before.length} entries before, ${after.length} after)`;
}

/** The server's folder where MOSS's build keeps it: the plugin places `server/` (its moss.placed.json), so it is used there and never
 *  copied into the run's staged copy (`run/bundled-plugins`). A source run's build is the dev stage; an installed one's is `bin/plugins`. */
const serverFolder = (ctx: ExampleCtx): string => {
  const at = [join(ctx.home, "run", "dev-bundled", "plugins", PLUGIN_ID, "server"), join(ctx.home, "bin", "plugins", PLUGIN_ID, "server")];
  return at.find((p) => existsSync(p)) ?? at[0]!;
};
/** The run's staged copy of the plugin's server folder, which a placed folder never has. */
const stagedCopyOfServer = (ctx: ExampleCtx): string => join(ctx.home, "run", "bundled-plugins", PLUGIN_ID, "server");

export const inTreeHas = async (ctx: ExampleCtx, sel: string): Promise<boolean> => {
  for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(sel)})`).catch(() => false)) === true) return true;
  return false;
};

/** A press on the first element of the window's tree that matches, as a person's click. */
export async function pressInTree(ctx: ExampleCtx, what: string, selector: string, text?: string, ms = 30_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await treeDocs(ctx.cdp)) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  });
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(700);
}

/** The workbench's own document: a frame on the loopback server that holds `.monaco-workbench` (a webview of the editor is on the
 *  same origin but holds none). */
export async function workbench(ctx: ExampleCtx): Promise<string | undefined> {
  for (const f of ctx.cdp.frames.values()) {
    if (f.type !== "iframe" && f.type !== "page") continue;
    if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(f.url)) continue;
    const drawn = await ctx.cdp.evaluate(f.session, "!!document.querySelector('.monaco-workbench .part.editor, .monaco-workbench .editor-group-container')").catch(() => false);
    if (drawn === true) return f.session;
  }
  return undefined;
}

/** What the server's frame holds and answers, for a row that waits in vain for the workbench. */
export async function workbenchFacts(ctx: ExampleCtx): Promise<string> {
    const loop = [...ctx.cdp.frames.values()].filter((f) => /^http:\/\/127\.0\.0\.1:\d+\//.test(f.url));
    const seen: string[] = [];
    for (const f of loop) {
      const v = await ctx.cdp.evaluate(f.session, "JSON.stringify({ state: document.readyState, title: document.title, body: (document.body && document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 160), workbench: !!document.querySelector('.monaco-workbench'), parts: [...document.querySelectorAll('.monaco-workbench .part')].map((p) => p.id).join(','), html: document.documentElement.outerHTML.length, scripts: [...document.scripts].map((s) => s.src.replace(/^.*\\/\\/[^/]+/, '')).slice(0, 4), failed: performance.getEntriesByType('resource').filter((e) => e.responseStatus !== 200 && e.responseStatus !== 304).slice(0, 5).map((e) => e.responseStatus + ' ' + e.name.replace(/^.*\\/\\/[^/]+/, '').slice(0, 80)), resources: performance.getEntriesByType('resource').length, isolated: self.crossOriginIsolated, sw: !!navigator.serviceWorker })").catch((e: Error) => `unreadable: ${e.message.slice(0, 80)}`);
      seen.push(`${f.type} ${f.url.replace(/[?#].*$/, "")}: ${String(v).slice(0, 400)}`);
    }
    const errs = ctx.cdp.console.filter((c) => c.level === "error" || c.level === "exception" || c.level === "log.error").slice(-6).map((c) => `${c.level} ${c.text.slice(0, 160)}`);
    for (const f of loop.slice(0, 1)) {
      const h = await ctx.cdp.evaluate(f.session, "fetch(location.pathname + '?tkn=' + new URLSearchParams(location.search).get('tkn')).then((r) => r.status + ' ' + r.headers.get('content-type') + ' ' + [...r.headers].filter((x) => /security|frame|opener|embedder|resource/i.test(x[0])).map((x) => x[0] + '=' + x[1].slice(0, 120)).join('; ')).catch((e) => 'fetch failed: ' + e.message)").catch((e: Error) => `unreadable: ${e.message.slice(0, 80)}`);
      seen.push(`its own page again: ${String(h).slice(0, 500)}`);
    }
    // What the server answers to the page's own address, asked from the run (not through the app): status, headers, the start of the body.
    const src = await (async () => {
      for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
        const v = await ctx.cdp.evaluate(d.session, "(document.querySelector('iframe[data-vscode=frame]') || {}).src || ''").catch(() => "");
        if (typeof v === "string" && v !== "") return v;
      }
      return "";
    })();
    if (src !== "") {
      const r = await fetch(src, { redirect: "manual" }).catch((e: Error) => e);
      if (r instanceof Error) seen.push(`asked from the run: ${r.message.slice(0, 120)}`);
      else {
        const body = await r.text().catch(() => "");
        seen.push(`asked from the run: ${r.status} ${r.headers.get("content-type")} ${body.length} bytes ${[...r.headers].filter(([k]) => /^(cross-origin|content-security|x-frame|set-cookie|location)/i.test(k)).map(([k, v]) => `${k}=${v.slice(0, 80)}`).join("; ")} body: ${body.replace(/\s+/g, " ").slice(0, 240)}`);
      }
    }
    for (const f of loop.slice(0, 1)) {
      const h = await ctx.cdp.evaluate(f.session, "fetch(location.pathname + '?tkn=' + new URLSearchParams(location.search).get('tkn')).then((r) => r.status + ' ' + r.headers.get('content-type') + ' ' + [...r.headers].filter((x) => /security|frame|opener|embedder|resource/i.test(x[0])).map((x) => x[0] + '=' + x[1].slice(0, 120)).join('; ')).catch((e) => 'fetch failed: ' + e.message)").catch((e: Error) => `unreadable: ${e.message.slice(0, 80)}`);
      seen.push(`its own page again: ${String(h).slice(0, 500)}`);
    }
    // The frame loaded again with its network watched: what it asked for, what answered, and what was refused.
    for (const f of loop.slice(0, 1)) {
      const events: string[] = [];
      const listen = (m: { method: string; params: any; sessionId?: string }): void => {
        if (m.sessionId !== f.session) return;
        const p = m.params;
        const short = (u: string) => String(u).replace(/^https?:\/\/[^/]+/, "").replace(/tkn=[^&]*/, "tkn=…").slice(0, 70);
        if (m.method === "Network.requestWillBeSent") events.push(`ask ${p.request?.method} ${short(p.request?.url)}${p.redirectResponse ? ` (after ${p.redirectResponse.status})` : ""}`);
        else if (m.method === "Network.responseReceived") events.push(`got ${p.response?.status} ${short(p.response?.url)} ${p.response?.mimeType} ${Object.entries(p.response?.headers ?? {}).filter(([k]) => /^(cross-origin|content-security|x-frame|set-cookie|location)/i.test(k)).map(([k, v]) => `${k}=${String(v).slice(0, 60)}`).join(";")}`);
        else if (m.method === "Network.loadingFailed") events.push(`failed ${p.errorText} ${p.blockedReason ?? ""} ${p.corsErrorStatus?.corsError ?? ""}`);
      };
      ctx.cdp.listeners.push(listen);
      await ctx.cdp.send("Network.enable", {}, f.session).catch(() => undefined);
      await ctx.cdp.send("Page.reload", { ignoreCache: true }, f.session).catch((e: Error) => events.push(`reload: ${e.message.slice(0, 60)}`));
      await sleep(6_000);
      ctx.cdp.listeners.splice(ctx.cdp.listeners.indexOf(listen), 1);
      seen.push(`reloaded: ${events.slice(0, 14).join(" ; ")}`);
    }
    // What the app says about this frame, from its own log: a navigation or a request it refused.
    const logged = ctx.appLog().split("\n").filter((l) => /tried to leave|refused a request|cancelled|127\.0\.0\.1|server page/i.test(l)).slice(-6).map((l) => l.replace(/tkn=[^&\s]*/g, "tkn=…").slice(0, 200));
    seen.push(`the app's log: ${logged.join(" ; ") || "nothing about it"}`);
    // The frame navigated again with the network watched (Network is switched on for each target as it attaches): what it asked for, what
    // answered, and every cookie the browser set aside and why (reasons only; a cookie's value is never printed).
    const events: string[] = [];
    const listen = (m: { method: string; params: any; sessionId?: string }): void => {
      const p = m.params;
      if (m.method === "Target.attachedToTarget" && /^http:\/\/127\.0\.0\.1:/.test(p.targetInfo?.url ?? "")) void ctx.cdp.send("Network.enable", {}, p.sessionId).catch(() => undefined);
      const short = (u: unknown) => String(u).replace(/^https?:\/\/[^/]+/, "").replace(/tkn=[^&]*/, "tkn=…").replace(/folder=[^&]*/, "folder=…").slice(0, 60);
      if (m.method === "Network.requestWillBeSent") events.push(`ask ${p.request?.method} ${short(p.request?.url)}${p.redirectResponse ? ` (after a ${p.redirectResponse.status})` : ""}`);
      else if (m.method === "Network.requestWillBeSentExtraInfo") events.push(`  its cookies sent=${(p.associatedCookies ?? []).filter((c: any) => (c.blockedReasons ?? []).length === 0).length} set aside=[${(p.associatedCookies ?? []).flatMap((c: any) => c.blockedReasons ?? []).join(",")}] has_vscode-tkn=${(p.associatedCookies ?? []).some((c: any) => c.cookie?.name === "vscode-tkn" && (c.blockedReasons ?? []).length === 0)}`);
      else if (m.method === "Network.responseReceived") events.push(`got ${p.response?.status} ${short(p.response?.url)} ${p.response?.mimeType}`);
      else if (m.method === "Network.responseReceivedExtraInfo") events.push(`  its cookies blocked=[${(p.blockedCookies ?? []).flatMap((c: any) => c.blockedReasons ?? []).join(",")}] status=${p.statusCode} set-cookie-attributes=${String((p.headers ?? {})["set-cookie"] ?? (p.headers ?? {})["Set-Cookie"] ?? "").replace(/vscode-tkn=[^;]*/, "vscode-tkn=…").slice(0, 160)}`);
      else if (m.method === "Network.loadingFailed") events.push(`failed ${p.errorText} ${p.blockedReason ?? ""}`);
    };
    ctx.cdp.listeners.push(listen);
    for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
      await ctx.cdp.evaluate(d.session, "(() => { const f = document.querySelector('iframe[data-vscode=frame]'); if (!f) return false; const s = f.src; f.src = 'about:blank'; setTimeout(() => { f.src = s; }, 400); return true; })()").catch(() => undefined);
    }
    await sleep(8_000);
    ctx.cdp.listeners.splice(ctx.cdp.listeners.indexOf(listen), 1);
    seen.push(`navigated again: ${events.slice(0, 24).join(" ; ") || "no network event came"}`);
    // Probes in the same layer: other addresses of the same server in frames of their own, to tell a refused redirect from a frame that loads nothing,
    // and whether a page the server answers without sending the person on loads. Printed with the token left out.
    if (src !== "") {
      const u = new URL(src);
      const tkn = u.searchParams.get("tkn") ?? "";
      const folder = u.searchParams.get("folder") ?? "";
      const probes = [`/version?tkn=${encodeURIComponent(tkn)}`, `/?folder=${encodeURIComponent(folder)}`, `/?tkn=${encodeURIComponent(tkn)}&probe=2`];
      for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
        for (const [i, path] of probes.entries()) {
          await ctx.cdp.evaluate(d.session, `(() => { const f = document.createElement('iframe'); f.setAttribute('data-probe', '${i}'); f.style.cssText = 'width:200px;height:100px'; f.src = ${JSON.stringify(u.origin + path)}; document.body.appendChild(f); return true; })()`).catch(() => undefined);
        }
        break;
      }
      await sleep(6_000);
      const mask = (x: string) => x.replace(/tkn=[^&]*/, "tkn=…").replace(/folder=[^&]*/, "folder=…");
      for (const [i, path] of probes.entries()) {
        const want = u.origin + path.split("?")[0];
        const f = [...ctx.cdp.frames.values()].find((x) => x.url.startsWith(want) && (i !== 1 ? x.url.includes(path.slice(path.indexOf("?") + 1, path.indexOf("?") + 6)) : !x.url.includes("tkn=")));
        const v = f === undefined ? "no frame target" : await ctx.cdp.evaluate(f.session, "JSON.stringify({ href: location.pathname + location.search.replace(/(tkn|folder)=[^&]*/g, '$1=…'), html: document.documentElement.outerHTML.length, body: (document.body && document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 100) })").catch((e: Error) => `unreadable: ${e.message.slice(0, 60)}`);
        seen.push(`probe ${mask(path)}: ${String(v).slice(0, 260)}`);
      }
    }
    return `the panel is ${(await inTreeHas(ctx, VIEW)) ? "open" : "not open"}; the server's frames: ${seen.join(" || ") || "none"}; the last console errors: ${errs.join(" || ") || "none"}`;
}

/** The Workspace Trust question a folder opened for the first time may ask: answered yes, as a person does. */
export async function answerTrust(ctx: ExampleCtx, session: string): Promise<void> {
  for (let i = 0; i < 8; i++) {
    const c = await ctx.cdp.centerOf(session, ".monaco-dialog-box button, .monaco-dialog-modal-block button", "trust").catch(() => undefined);
    if (c === undefined) { await sleep(500); continue; }
    out("trust_question=answered yes");
    await ctx.cdp.click(session, c.x, c.y);
    await sleep(800);
    return;
  }
}

/** A key press as the page's own shortcuts see it (Cmd on a Mac, Ctrl elsewhere). */
export async function chord(ctx: ExampleCtx, session: string, key: string, code: string, vk: number, withModifier = true): Promise<void> {
  const modifiers = !withModifier ? 0 : process.platform === "darwin" ? 4 : 2;
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
  await ctx.cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base }, session);
  await ctx.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, session);
}

/** Opens `EDITOR_FILE` in the editor: its row in the Explorer pressed, or, when the Explorer shows no such row, Quick Open (the
 *  shortcut and the name). */
export async function openFile(ctx: ExampleCtx, session: string): Promise<string> {
  const row = await until("the file's row in the Explorer", 30_000, async () => ctx.cdp.centerOf(session, ".monaco-list-row", `=${EDITOR_FILE}`), async () => "no row of that name").catch(() => undefined);
  if (row !== undefined) {
    await ctx.cdp.click(session, row.x, row.y);
    return "explorer";
  }
  await chord(ctx, session, "p", "KeyP", 80);
  await sleep(500);
  await ctx.cdp.send("Input.insertText", { text: EDITOR_FILE }, session);
  await sleep(700);
  await ctx.cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, session);
  await ctx.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, session);
  return "quick-open";
}

/** The text typed at the end of the open file, then Save. */
async function typeAndSave(ctx: ExampleCtx, session: string): Promise<void> {
  const text = await until("the file's text in the editor", 30_000, async () => ctx.cdp.centerOf(session, ".editor-instance .monaco-editor .view-lines"));
  // A runner's window may not be the focused one (Windows): the page is told it is, so the editor takes the keys.
  await ctx.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, session).catch(() => undefined);
  await ctx.cdp.click(session, text.x, text.y);
  await sleep(300);
  // The editor's own input must hold the focus before text goes in: say what has it, and give it the focus when it is elsewhere.
  const focus = (what: string) => ctx.cdp.evaluate(session, `(() => { const a = document.activeElement; return ${JSON.stringify(what)} + ' page_focused=' + document.hasFocus() + ' active=' + (a ? a.tagName + '.' + String(a.className).slice(0, 40) : 'none'); })()`).catch(() => "unreadable");
  out(`${await focus("after the click")}`);
  const inEditor = await ctx.cdp.evaluate(session, "(() => { const a = document.activeElement; return !!a && a.classList.contains('inputarea'); })()").catch(() => false);
  if (inEditor !== true) {
    const seen = await ctx.cdp.evaluate(session, `JSON.stringify({ inputs: document.querySelectorAll('textarea.inputarea').length, editors: document.querySelectorAll('.editor-instance').length, atClick: (() => { const e = document.elementFromPoint(${Math.round(text.x)}, ${Math.round(text.y)}); return e ? e.tagName + '.' + String(e.className).slice(0, 60) : 'none'; })(), viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, click: [${Math.round(text.x)}, ${Math.round(text.y)}] })`).catch(() => "unreadable");
    out(`editor_focus_diagnosis=${String(seen).slice(0, 400)}`);
    // The editor group takes the focus by the workbench's own key (Ctrl+1), whatever the click landed on; then the editor's input is given it.
    await chord(ctx, session, "1", "Digit1", 49);
    await sleep(500);
    await ctx.cdp.evaluate(session, "(() => { const t = document.querySelector('.editor-instance textarea.inputarea'); if (t) t.focus(); return !!t; })()").catch(() => undefined);
    out(`${await focus("after Ctrl+1 and focusing its input")}`);
  }
  await chord(ctx, session, "End", "End", 35);
  await ctx.cdp.send("Input.insertText", { text: `\n${EDITOR_MARK}\n` }, session);
  await sleep(500);
  await chord(ctx, session, "s", "KeyS", 83);
}

/** The server's own folder is not the editor's to write in, and nothing of the plugin's was downloaded. */
async function noFetch(ctx: ExampleCtx): Promise<void> {
  const plugin = (await ctx.rpc.request<{ plugin: { manifest?: { downloads?: unknown } } }>("plugin.get", { id: PLUGIN_ID }).catch(() => undefined))?.plugin;
  if (plugin === undefined) return fail("the bundled MOSS Editor plugin isn't there (plugin.get answered nothing)");
  if (plugin.manifest?.downloads !== undefined) fail("MOSS Editor's manifest still names a download: it should fetch nothing");
  const placed = join(ctx.home, "plugin-downloads", PLUGIN_ID);
  out(`download_folder_exists=${existsSync(placed)}`);
  if (existsSync(placed)) fail(`the plugin has a downloads folder (${placed}): something was fetched`);
}

/** The panel's frame address (the editor's page with the token and the folder), once the panel has one. */
export async function frameSrc(ctx: ExampleCtx): Promise<string | undefined> {
  for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
    const v = await ctx.cdp.evaluate(d.session, "(document.querySelector('iframe[data-vscode=frame]') || {}).src || ''").catch(() => "");
    if (typeof v === "string" && v !== "") return v;
  }
  return undefined;
}

/** The panel opened, timed from the press to its frame being on the server's address; and what the server answers that address. */
export async function openFrame(ctx: ExampleCtx): Promise<{ ms: number; src: string; answer: string }> {
  const t0 = Date.now();
  if (!(await inTreeHas(ctx, VIEW))) await openOwnPanel(ctx.cdp, TITLE, 60_000);
  const src = await until("the panel's frame on the editor's server", OPEN_LIMIT_MS, () => frameSrc(ctx));
  const ms = Date.now() - t0;
  // The frame shows the page with no token in its address (the token was sent first, out of sight, and the server's cookie carries it).
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(src) || /tkn=/.test(src)) fail(`the panel's frame is on ${src.replace(/[?#].*$/, "")} with${/tkn=/.test(src) ? "" : "out"} a token in its address, not on the loopback page with no token`);
  const answer = `framed ${src.replace(/^http:\/\/127\.0\.0\.1:\d+/, "").replace(/folder=[^&]*/, "folder=…")}`;
  return { ms, src, answer };
}

export async function editorOpenStep(ctx: ExampleCtx): Promise<string> {
  try {
    const state = (await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id: PLUGIN_ID }).catch(() => undefined))?.plugin.state;
    out(`plugin_state=${state}`);
    if (state !== "running") fail(`the bundled MOSS Editor plugin is ${state ?? "not installed"}, not running`);
    const server = serverFolder(ctx);
    if (!existsSync(join(server, process.platform === "win32" ? "node.exe" : "node"))) fail(`the release's server isn't in the build (${server} has no node): the run's build staged nothing for MOSS Editor`);
    run.before = JSON.stringify(listing(server));
    // Placed: the server runs where the build keeps it, and the start copied none of it (its bytes are in the home once).
    out(`placed_server=${server.replace(/\\/g, "/")} staged_copy_has_server=${existsSync(stagedCopyOfServer(ctx))}`);
    if (existsSync(stagedCopyOfServer(ctx))) fail(`the engine's start copied the editor's server into its staged copy (${stagedCopyOfServer(ctx)}): a placed folder is used where the build keeps it`);
    await noFetch(ctx);

    const code = (await ensureCodingSession(ctx, { withFile: true })) ?? fail("this run could not start a coding session");
    // The state rows' own two sessions, started now with the first (editor-state-step.ts says why).
    await prepareStateSessions(ctx);
    const folder = join(dirname(ctx.home), FILES_FOLDER);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, EDITOR_FILE), "first line\n");
    run.folder = folder;
    await toCodingSession(ctx.cdp, code, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));

    const cold = await openFrame(ctx);
    out(`cold_open_ms=${cold.ms} (press to the frame on the server) ${cold.answer}`);
    // Warm: the panel closed and opened again while the server runs.
    await closeOwnPanel(ctx.cdp, TITLE, 30_000);
    await until("the panel closed", 20_000, async () => ((await inTreeHas(ctx, VIEW)) ? undefined : true));
    const warm = await openFrame(ctx);
    out(`warm_open_ms=${warm.ms} (press to the frame on the server)`);
    return `editor ${osName()}: MOSS Editor opened with no fetch: the panel's frame was on the server in ${cold.ms} ms cold and ${warm.ms} ms warm, and ${cold.answer}`;
  } catch (e) {
    run.failed = "open";
    throw e;
  }
}

/** Every file under `root` (bounded) that holds the mark: where a save really wrote. */
function whereWritten(root: string, mark: string): string[] {
  const found: string[] = [];
  let seen = 0;
  const walk = (d: string): void => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (found.length >= 5 || seen > 20_000) return;
      const p = join(d, n);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && st.size < 1_000_000) { seen++; try { if (readFileSync(p, "utf8").includes(mark)) found.push(relative(root, p)); } catch { /* unreadable */ } }
    }
  };
  walk(root);
  return found;
}

/** What the editor and the disk say after the typing and the save: whether the keys arrived (the editor's text, a dirty tab), the folder it
 *  opened, what it told the person, and where the mark was written. Facts only; the token never. */
async function saveEvidence(ctx: ExampleCtx, session: string, folder: string, when: string): Promise<void> {
  const ui = await ctx.cdp.evaluate(session, `JSON.stringify({
    title: document.title,
    tabs: [...document.querySelectorAll('.tabs-container .tab')].map((t) => (t.getAttribute('aria-label') || '') + ' dirty=' + t.classList.contains('dirty') + ' active=' + t.classList.contains('active')).slice(0, 4),
    textHasMark: [...document.querySelectorAll('.editor-instance .monaco-editor .view-lines')].some((e) => (e.textContent || '').includes(${JSON.stringify(EDITOR_MARK)})),
    notifications: [...document.querySelectorAll('.notifications-toasts .notification-list-item-message, .notifications-center .notification-list-item-message')].map((e) => (e.textContent || '').slice(0, 160)).slice(0, 3),
    dialogs: [...document.querySelectorAll('.monaco-dialog-box')].map((e) => (e.textContent || '').replace(/\\s+/g, ' ').slice(0, 160)).slice(0, 2),
    status: [...document.querySelectorAll('.statusbar-item')].map((e) => (e.textContent || '').trim()).filter(Boolean).slice(0, 8),
    folderParam: new URLSearchParams(location.search).get('folder'),
    path: location.pathname,
  })`).catch((e: Error) => `unreadable: ${e.message.slice(0, 80)}`);
  const data = join(ctx.home, "plugin-data", PLUGIN_ID);
  const inFolder = whereWritten(folder, EDITOR_MARK);
  const inData = whereWritten(data, EDITOR_MARK);
  const file = join(folder, EDITOR_FILE);
  out(`save_evidence(${when}) editor=${String(ui).slice(0, 700)} session_folder=${folder.replace(/\\/g, "/")} on_disk_has_mark=${readFileSync(file, "utf8").includes(EDITOR_MARK)} mark_under_session_folder=${JSON.stringify(inFolder)} mark_under_server_data=${JSON.stringify(inData)}`);
}

/** The look the workbench has now, read from its own computed styles: the scheme's class, the colours MOSS's look sets and the ones VS Code's
 *  blue would be in (status bar, activity bar, focus, buttons, links), each with whether its hue is blue (190 to 250 degrees, saturated), and
 *  whether a title bar or a menu bar is drawn. Printed as evidence; nothing here fails the row. */
async function lookEvidence(ctx: ExampleCtx, scheme: "light" | "dark"): Promise<void> {
  ctx.setAppearance?.(scheme);
  await sleep(4_000);
  const session = await workbench(ctx);
  if (session === undefined) { out(`look_${scheme}=no workbench to read`); return; }
  const v = await ctx.cdp.evaluate(session, `(() => {
    const cs = getComputedStyle(document.body);
    const hue = (c) => { const m = /rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/.exec(c) || []; if (!m[1]) return 'n/a'; const [r, g, b] = [m[1], m[2], m[3]].map((x) => Number(x) / 255); const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (d === 0) return 'grey'; const l = (mx + mn) / 2, sat = d / (1 - Math.abs(2 * l - 1)); let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h = Math.round(((h * 60) + 360) % 360); return (h >= 190 && h <= 250 && sat > 0.2 ? 'BLUE ' : '') + 'h' + h + ' s' + sat.toFixed(2); };
    const host = document.querySelector('.monaco-workbench') || document.body; const probe = document.createElement('div'); host.appendChild(probe);
    const col = (name) => { probe.style.color = 'var(' + name + ')'; const c = getComputedStyle(probe).color; return name.replace('--vscode-', '') + '=' + c + ' (' + hue(c) + ')'; };
    const names = ['--vscode-editor-background', '--vscode-sideBar-background', '--vscode-activityBar-background', '--vscode-activityBar-activeBorder', '--vscode-statusBar-background', '--vscode-statusBar-foreground', '--vscode-focusBorder', '--vscode-button-background', '--vscode-textLink-foreground', '--vscode-list-activeSelectionBackground', '--vscode-activityBarBadge-background', '--vscode-progressBar-background', '--vscode-tab-activeBorderTop', '--vscode-editorCursor-foreground'];
    const out = names.map(col);
    probe.remove();
    const box = (sel) => { const e = document.querySelector(sel); if (!e) return sel + ':none'; const r = e.getBoundingClientRect(); const st = getComputedStyle(e); return sel + ':' + Math.round(r.width) + 'x' + Math.round(r.height) + (st.display === 'none' || r.height === 0 ? ' hidden' : ' shown'); };
    return JSON.stringify({ body: (document.querySelector('.monaco-workbench') || document.body).className.replace(/\\s+/g, ' ').slice(0, 120), real: ['.part.statusbar', '.part.activitybar', '.part.sidebar', '.monaco-editor-background'].map((q) => { const e = document.querySelector(q); return e ? q + '=' + getComputedStyle(e).backgroundColor + ' (' + hue(getComputedStyle(e).backgroundColor) + ')' : q + ':none'; }), menubarText: (document.querySelector('.menubar') || {}).className || 'none', font: getComputedStyle(document.querySelector('.monaco-workbench') || document.body).fontFamily.slice(0, 80), parts: [box('.part.titlebar'), box('.menubar'), box('.part.activitybar'), box('.part.statusbar'), box('.part.sidebar'), box('.part.editor')], colours: out });
  })()`).catch((e: Error) => `unreadable: ${e.message.slice(0, 80)}`);
  out(`look_${scheme}=${String(v).slice(0, 1800)}`);
}

export async function editorEditStep(ctx: ExampleCtx): Promise<string> {
  if (run.failed !== undefined || run.folder === undefined) fail(`needs the row before (${run.failed ?? "not run"})`);
  const folder = run.folder!;
  const t0 = Date.now();
  if (!(await inTreeHas(ctx, VIEW))) await openOwnPanel(ctx.cdp, TITLE, 60_000);
  const session = await until("the editor's workbench drawn in the panel", 30_000, () => workbench(ctx), () => workbenchFacts(ctx));
  out(`workbench_drawn_ms=${Date.now() - t0}`);
  // Evidence only (CE9): whether this first open of the unit, on a new server data folder, shows Restricted Mode and asks the trust
  // question, so a later row's trust can be compared with it.
  await sleep(3_000);
  const trustNow = await ctx.cdp.evaluate(session, "(() => { const items = [...document.querySelectorAll('.part.statusbar .statusbar-item')]; const badge = items.some((i) => /restricted mode/i.test(i.innerText || i.getAttribute('aria-label') || '')); const banner = !!document.querySelector('.editor .banner, .monaco-workbench .banner') && /restricted mode/i.test((document.querySelector('.monaco-workbench .banner') || {}).innerText || ''); const dialog = [...document.querySelectorAll('.monaco-dialog-box')].map((d) => (d.innerText || '').replace(/\\s+/g, ' ').slice(0, 160)); return JSON.stringify({ badge, banner, dialog }); })()").catch((e: Error) => `unreadable: ${e.message.slice(0, 80)}`);
  out(`first_open_trust=${String(trustNow)}`);
  await answerTrust(ctx, session);
  out(`file_opened_by=${await openFile(ctx, session)}`);
  await typeAndSave(ctx, session);
  const file = join(folder, EDITOR_FILE);
  const marked = () => readFileSync(file, "utf8").includes(EDITOR_MARK);
  const waitDisk = async (ms: number): Promise<boolean> => { for (let t = 0; t < ms && !marked(); t += 500) await sleep(500); return marked(); };
  if (!(await waitDisk(8_000))) {
    await saveEvidence(ctx, session, folder, "after Ctrl+S");
    // The command palette's own Save, to tell the chord from the save: F1, the command's name, Enter.
    await chord(ctx, session, "F1", "F1", 112, false);
    await sleep(500);
    await ctx.cdp.send("Input.insertText", { text: "File: Save" }, session);
    await sleep(800);
    await ctx.cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, session);
    await ctx.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, session);
    const saved = await waitDisk(10_000);
    out(`save_by_palette=${saved}`);
    if (!saved) await saveEvidence(ctx, session, folder, "after the palette's Save");
  }
  const onDisk = await until(`${EDITOR_MARK} on disk`, 5_000, async () => (marked() ? readFileSync(file, "utf8") : undefined), async () => `the file holds ${JSON.stringify(readFileSync(file, "utf8").slice(0, 200))}`);
  out(`saved_bytes=${onDisk.length}`);
  // The look, light and dark, read from the workbench's own styles (evidence only).
  for (const scheme of ["light", "dark"] as const) await lookEvidence(ctx, scheme).catch((e: Error) => out(`look_${scheme}_failed=${e.message.slice(0, 120)}`));
  ctx.setAppearance?.("system");
  if (!onDisk.startsWith("first line")) fail(`the saved file lost its first line: ${JSON.stringify(onDisk.slice(0, 120))}`);
  return `editor ${osName()}: the workbench was drawn (${Date.now() - t0} ms after the press), ${EDITOR_FILE} of the session's folder was opened, edited and saved in it, and the file on disk holds ${EDITOR_MARK}`;
}

export async function editorFolderStep(ctx: ExampleCtx): Promise<string> {
  if (run.failed !== undefined || run.before === undefined) fail(`needs the row before (${run.failed ?? "not run"})`);
  // The panel closed, as a person leaves it; the server may still run (it stops 15 minutes after the last panel).
  await closeOwnPanel(ctx.cdp, TITLE, 30_000).catch(() => undefined);
  const after = listing(serverFolder(ctx));
  const diff = firstDifference(JSON.parse(run.before!) as string[], after);
  out(`server_folder_entries=${after.length} unchanged=${diff === undefined}`);
  if (diff !== undefined) fail(`the editor server wrote in its own folder in the build: ${diff}`);
  return `editor ${osName()}: after the open, the edit and the close, the server's folder holds the same ${after.length} entries with the same sizes and SHA-256`;
}
