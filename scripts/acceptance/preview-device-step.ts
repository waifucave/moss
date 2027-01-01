// The device preview plugin (plugins/preview) against the REAL tool, on a GitHub macOS runner only (the `preview-device` unit; ci.yml's
// `preview-device` job): the plugin installs from its folder behind its OK card, whose text is asserted from the manifest, and the
// panel's own "Get the tool" button, pressed through DevTools as a person presses it, makes the ENGINE fetch baguette from its pinned
// URL, check the pinned size and SHA-256 and unpack it. The row never fetches, hashes or unpacks anything itself: it reads what the engine
// placed (its own stamp and log line, the folder's listing) and prints it as `ROW …` lines in the job's log.
//
// The plugin is bundled in a source run, and a bundled id is never installed over, so the row installs a copy of the folder under another
// id and switches the bundled one off, as the conversation copy's row does. The copy is the plugin built as the release builds it (a folder install
// builds a client load-time and cannot reach the SDK's screen viewer from outside the checkout), with only its id changed.
//
// On runners with an available iOS device, exercise the same panel through its first decoded picture and shutdown.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpSync, mkdtempSync, accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { OUTSIDE_PROGRAM_LINE, downloadSizeWords } from "../../packages/plugin-sdk/src/manifest/validate";
import { outsideProgramLabel } from "../../packages/plugin-sdk/src/manifest/servers";
import { AvccReader, AVCC_TAG } from "../../plugins/preview/shared/avcc";
import { checkDownloadProgram } from "../../packages/core/src/plugin-downloads/program";
import { downloadFolder, downloadNameFolder, DOWNLOAD_FILES, DOWNLOAD_STAMP } from "../../packages/core/src/plugin-downloads/paths";
import { callTurn, closeOwnPanel, fail, layerDocs, openOwnPanel, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames, ensureCodingSession, toCodingSession } from "./ui-steps";
import { notOnLinux } from "./not-on-linux";
import { buildPluginForShipping, hostShipTarget } from "../../packages/core/src/registry/ship";

export const PREVIEW_CARD_STEP = "preview-device: the preview plugin installs from its folder behind its OK card, which names xcrun, plutil and sips and names baguette in one line (its download, size and host, the program it runs outside the sandbox and the process it keeps running), pressed in the window";
export const PREVIEW_DOWNLOAD_STEP = "preview-device: the panel's \"Get the tool\" pressed, the engine fetches baguette from its pinned address, checks the pinned size and SHA-256 and unpacks it, and the program is in the unpacked folder and executable";
export const PREVIEW_DEVICE_STEPS = [PREVIEW_CARD_STEP, PREVIEW_DOWNLOAD_STEP] as const;

/** The copy's id (the bundled `preview` is the same plugin; see the file's head). */
export const COPY_ID = "preview-device";
export const SKIPPED_OFF_GITHUB = "preview-device: runs on GitHub's runners only (the engine downloads the tool and the Simulator is the runner's)";
const NOT_MAC = "the Simulator's tool is a macOS program, and the download is for darwin-arm64";

/** A hosted runner, and only one: nothing of this unit runs on a person's own computer. */
export function onRunner(env: Record<string, string | undefined> = process.env): boolean {
  return env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted";
}

// A fresh iOS runtime on a hosted Mac can suspend the entire VM for over a minute.
// Run the real stream and input check after the desktop processes exit. Only
// shut down the phone this unit started, and never interact with an existing one.
type Devices = Record<string, { udid: string; name: string; state: string }[]>;
export function previewPhone(devices: Devices) {
  const phones = Object.entries(devices)
    .filter(([runtime]) => runtime.includes(".SimRuntime.iOS-"))
    .sort(([a], [b]) => Number(b.endsWith("iOS-26-5")) - Number(a.endsWith("iOS-26-5")))
    .flatMap(([, list]) => list.filter((d) => d.name.startsWith("iPhone") && /^[0-9a-f-]{36}$/i.test(d.udid)));
  return phones.find((d) => d.state === "Booted") ?? phones.find((d) => d.state === "Shutdown" && d.name === "iPhone 17e") ?? phones.find((d) => d.state === "Shutdown");
}

export function previewTablet(devices: Devices, phoneId: string) {
  return Object.values(devices).find(list => list.some(d => d.udid === phoneId))
    ?.find(d => d.name.startsWith("iPad") && d.state === "Shutdown" && /^[0-9a-f-]{36}$/i.test(d.udid));
}

/** Use the phone the agent just booted, before opening the app. A second boot left the runner
 *  doing the same cold-start work twice, while the tool was trying to read the app. */
export async function checkPreviewStream(program: string, udid: string): Promise<void> {
  if (!onRunner() || process.platform !== "darwin") throw new Error(SKIPPED_OFF_GITHUB);
  const input = JSON.stringify({ type: "key", code: "Escape" }) + "\n";
  const child = Bun.spawn([program, "input", "--udid", udid], { stdin: new TextEncoder().encode(input.repeat(2)), stdout: "pipe", stderr: "inherit" });
  const end = setTimeout(() => child.kill("SIGKILL"), 180_000);
  const stdout = await new Response(child.stdout).text();
  const code = await child.exited;
  clearTimeout(end);
  if (code !== 0) fail("Baguette input exited with " + code);
  if (stdout.trim().split("\n").filter((line) => JSON.parse(line).ok === true).length !== 2) fail("Baguette did not acknowledge both keys");
  row("input processes=1 acknowledged_keys=2");
  const opened = Date.now();
  const stream = Bun.spawn([program, "stream", "--udid", udid, "--format", "avcc", "--fps", "30", "--scale", "1"], { stdout: "pipe", stderr: "inherit", stdin: "pipe" });
  const limit = setTimeout(() => stream.kill("SIGKILL"), 240_000);
  try {
    const reader = stream.stdout.getReader();
    const avcc = new AvccReader();
    let config = false, key = false, seed = false;
    while (!key) {
      const chunk = await reader.read();
      if (chunk.done) fail("Baguette ended before a configured key frame (config=" + config + ", seed=" + seed + ")");
      for (const frame of avcc.push(chunk.value!)) {
        if (!seed && frame.tag === AVCC_TAG.seed) {
          seed = true;
          row("picture jpeg_seed_bytes=" + frame.payload.length + " ms=" + (Date.now() - opened));
        }
        if (frame.tag === AVCC_TAG.config && frame.payload.length > 0) config = true;
        if (config && frame.tag === AVCC_TAG.key && frame.payload.length > 0) key = true;
      }
    }
    row("picture native_avcc_key_ms=" + (Date.now() - opened));
  } finally {
    clearTimeout(limit);
    stream.kill("SIGKILL");
    await stream.exited;
  }
}

/** The devices this run checks, one after the other: both, or the one a job of its own names (ci.yml). Each has the same minutes. */
export const previewFamilies = (only = process.env.MOSS_PREVIEW_FAMILY): readonly ("iPad" | "iPhone")[] => {
  if (only === undefined || only === "") return ["iPad", "iPhone"];
  if (only !== "iPad" && only !== "iPhone") throw new Error(`MOSS_PREVIEW_FAMILY is ${only}, not iPad or iPhone`);
  return [only];
};
const MINUTES = 15;

let helperCopy: string | undefined;
export async function previewHardwareUnit(): Promise<void> {
  if (!onRunner() || process.platform !== "darwin" || !helperCopy) return;
  try {
    const simctl = (...args: string[]) => promisify(execFile)("/usr/bin/xcrun", ["simctl", ...args], { timeout: 420_000, maxBuffer: 8 * 1024 * 1024 });
    const result = await simctl("list", "devices", "available", "-j");
    const devices: Devices = JSON.parse(result.stdout).devices;
    const phone = previewPhone(devices);
    if (!phone || phone.state === "Booted") return fail("preview-device needs a stopped iPhone on its own runner");
    // Only the two stopped devices chosen here ever belong to this unit.
    const pad = previewTablet(devices, phone.udid);
    if (!pad) return fail("No stopped iPad on the iPhone's runtime");
    const failures: string[] = [];
    for (const family of previewFamilies()) {
      const device = family === "iPad" ? pad : phone;
      const tool = Bun.spawn([process.execPath, join(import.meta.dir, "simulator-real.ts"), helperCopy, device.udid, family], { stdout: "inherit", stderr: "inherit" });
      const limit = setTimeout(() => tool.kill("SIGKILL"), MINUTES * 60_000);
      const code = await tool.exited;
      clearTimeout(limit);
      if (code !== 0) {
        // The phone's or tablet's own minutes are over: the last row above says how far it came, and no FAIL line may be there.
        failures.push(tool.signalCode === "SIGKILL" ? `${family} was ended after its ${MINUTES} minutes` : `${family} ended with ${code}`);
        // A killed child can't dispose its own simulator. Leave the failure recorded and free the runner.
        if (tool.signalCode === "SIGKILL") await simctl("shutdown", device.udid).catch(() => undefined);
      }
    }
    if (failures.length) fail(`Simulator checks: ${failures.join(", ")}. See the FAIL lines above.`);
  } finally {
    if (helperCopy) rmSync(helperCopy, { recursive: true, force: true });
    helperCopy = undefined;
  }
}

// ---- what the plugin's manifest says, read from the tree ----

const REPO = resolve(import.meta.dir, "..", "..");
const PLUGIN_DIR = join(REPO, "plugins", "preview");

export interface PreviewManifest {
  name: string;
  host: { outside: { programs: string[]; spawns: { name: string; program: string }[] } };
  downloads: Record<string, { url: string; sha256: string; size: number; root?: string; title?: string }>;
  contributes: { ui: { title: string; key: string }[] };
}

export function readManifest(dir = PLUGIN_DIR): PreviewManifest {
  return JSON.parse(readFileSync(join(dir, "moss.json"), "utf8")) as PreviewManifest;
}

/** `download:<name>/<path>` as a manifest names a program of a download. */
export function parseDownloadProgram(program: string): { name: string; path: string } | undefined {
  const m = /^download:([^/]+)\/(.+)$/.exec(program);
  return m === null ? undefined : { name: m[1]!, path: m[2]! };
}

/** The strings a card holds, each line apart (the card's list items are separate strings; a long one is split in parts by the core). */
export function cardLinesOf(card: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") out.push(...v.split("\n").map((l) => l.trim()).filter((l) => l !== ""));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object") Object.values(v as Record<string, unknown>).forEach(walk);
  };
  walk(card);
  return out;
}

export interface ExpectedCard {
  /** The line for each plain program (`xcrun`, `plutil`). */
  programs: string[];
  /** The one line that names the tool. */
  tool: string;
}

/** What the card must say, from the manifest: a plain program's line, and the tool's one line (the download's title, size and host, the path it runs, the process's name). */
export function expectedCard(m: PreviewManifest): ExpectedCard {
  const programs = m.host.outside.programs.filter((p) => parseDownloadProgram(p) === undefined).map((p) => `${OUTSIDE_PROGRAM_LINE}: ${outsideProgramLabel(p)}.`);
  const program = m.host.outside.programs.find((p) => parseDownloadProgram(p) !== undefined) ?? "";
  const parsed = parseDownloadProgram(program);
  const d = parsed === undefined ? undefined : m.downloads[parsed.name];
  const spawns = m.host.outside.spawns.filter((s) => s.program === program);
  if (parsed === undefined || d === undefined || spawns.length === 0) throw new Error("the manifest names no download program with a spawn");
  const tool = `Careful: it downloads "${d.title ?? parsed.name}" (${downloadSizeWords(d.size)}) from ${new URL(d.url).hostname} when it first needs it, checked against the hash in its manifest, and runs ${parsed.path} from it outside MOSS's sandbox, with whatever arguments it chooses and your own access (your sign-ins, your Keychain, your files and your network).` + spawns.map((spawn) => ` It keeps it running as its process "${spawn.name}" and talks to it through its input and output.`).join("");
  return { programs, tool };
}

/** What is wrong with a card's text; empty when it says the three things. */
export function cardProblems(lines: readonly string[], want: ExpectedCard): string[] {
  const problems: string[] = [];
  for (const p of want.programs) if (!lines.includes(p)) problems.push(`the programs line is missing: expected "${p}"`);
  const named = lines.filter((l) => /^(Careful: |It )/.test(l) && /baguette/i.test(l));
  if (!lines.includes(want.tool)) problems.push(`the tool's line differs: expected "${want.tool}" ; got ${named.length === 0 ? "no line that names it" : named.map((l) => `"${l}"`).join(" and ")}`);
  if (named.length !== 1) problems.push(`the tool is named in ${named.length} lines, not one: ${named.map((l) => `"${l.slice(0, 120)}"`).join(" | ")}`);
  return problems;
}

// ---- what the engine placed ----

export interface Entry { name: string; kind: "dir" | "file"; size: number; exec: boolean }

/** A folder's own entries (not their contents): name, kind, size, and whether a file is executable. */
export function listFolder(dir: string): Entry[] {
  return readdirSync(dir).sort().map((name) => {
    const st = statSync(join(dir, name));
    let exec = false;
    if (st.isFile()) { try { accessSync(join(dir, name), constants.X_OK); exec = true; } catch { exec = false; } }
    return { name, kind: st.isDirectory() ? "dir" as const : "file" as const, size: st.size, exec };
  });
}

export const showEntries = (entries: readonly Entry[]): string => entries.map((e) => `${e.name}${e.kind === "dir" ? "/" : ""}=${e.kind === "dir" ? "dir" : `${e.size}${e.exec ? " x" : ""}`}`).join(", ");

/** Two levels of a folder, as text, for a failure that must say what was found. */
export function treeText(dir: string, depth = 2): string {
  if (!existsSync(dir)) return `(no folder ${dir})`;
  const walk = (d: string, level: number): string[] => listFolder(d).flatMap((e) => [`${"  ".repeat(level)}${e.name}${e.kind === "dir" ? "/" : ` (${e.size}${e.exec ? ", executable" : ""})`}`, ...(e.kind === "dir" && level + 1 < depth ? walk(join(d, e.name), level + 1) : [])]);
  return walk(dir, 0).join(" | ");
}

/** What is wrong with the unpacked folder: the program must be there as a file and executable. */
export function layoutProblems(filesDir: string, path: string): string[] {
  const at = join(filesDir, ...path.split("/"));
  const found = `found in ${DOWNLOAD_FILES}/: ${treeText(filesDir)}`;
  if (!existsSync(at)) return [`the program ${path} is not in the unpacked folder (${found})`];
  if (!statSync(at).isFile()) return [`${path} in the unpacked folder is not a file (${found})`];
  try { accessSync(at, constants.X_OK); } catch { return [`${path} is there and is not executable (${found})`]; }
  return [];
}

/** The engine's own record of a placed download (its stamp), or why there is none. */
export function readStamp(folder: string): { sha256?: string; size?: number; root?: string; files?: number; why?: string } {
  try {
    const s = JSON.parse(readFileSync(join(folder, DOWNLOAD_STAMP), "utf8")) as { sha256?: string; size?: number; root?: string; files?: unknown[] };
    return { ...(s.sha256 !== undefined ? { sha256: s.sha256 } : {}), ...(s.size !== undefined ? { size: s.size } : {}), ...(s.root !== undefined ? { root: s.root } : {}), ...(Array.isArray(s.files) ? { files: s.files.length } : {}) };
  } catch (e) {
    return { why: `no stamp at ${join(folder, DOWNLOAD_STAMP)}: ${String((e as Error).message ?? e).slice(0, 120)}` };
  }
}

// ---- the row's state and its lines ----

interface Run { codeId?: string; installed?: boolean; bundledOff?: boolean; failed?: string }
const run: Run = {};

const row = (line: string): void => console.error(`ROW ${line.replace(/\s+/g, " ").slice(0, 3000)}`);

/** The plugin built as MOSS's release builds a plugin (its client and host bundled into modules, so nothing needs the checkout's installed packages), written under
 *  `dir` with its id changed: a built tree is what a folder install takes of a plugin whose client imports the SDK's screen viewer. */
export async function buildCopy(dir: string, source = PLUGIN_DIR): Promise<string> {
  const target = hostShipTarget() ?? fail(`no plugin build target for ${process.platform}-${process.arch}`);
  const to = join(dir, COPY_ID);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await buildPluginForShipping(source, { target, out: to, dev: true });
  const m = JSON.parse(readFileSync(join(to, "moss.json"), "utf8")) as Record<string, unknown>;
  m.id = COPY_ID;
  writeFileSync(join(to, "moss.json"), `${JSON.stringify(m, null, 2)}\n`);
  // A document reads only the strings whose keys start with its plugin's id and a dot (apps/desktop/src/main/ui/strings.ts `stringTable`): the plugin's
  // keys are `preview.*`, so the copy's keys, and every place its code names one, take the copy's id. The same text change in each file, nothing else.
  const rename = (dirPath: string): void => {
    for (const e of readdirSync(dirPath, { withFileTypes: true })) {
      const f = join(dirPath, e.name);
      if (e.isDirectory()) rename(f);
      else if (/\.(js|json)$/.test(e.name) && e.name !== "moss.json") writeFileSync(f, readFileSync(f, "utf8").replace(/(["'`])preview\./g, `$1${COPY_ID}.`));
    }
  };
  rename(to);
  return to;
}

type Pressed = (what: string, selector: string, text?: string, ms?: number) => Promise<void>;

async function pressInTree(ctx: ExampleCtx, what: string, selector: string, text?: string, ms = 30_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await treeDocs(ctx.cdp)) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, () => dumpFrames(ctx.cdp));
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(700);
}

async function inLayer<T>(ctx: ExampleCtx, expr: string): Promise<T | undefined> {
  for (const d of await layerDocs(ctx.cdp, COPY_ID)) {
    const v = await ctx.cdp.evaluate(d.session, expr).catch(() => undefined);
    if (v !== undefined && v !== null && v !== false && v !== "") return v as T;
  }
  return undefined;
}

async function pressInLayer(ctx: ExampleCtx, what: string, selector: string, text?: string, ms = 30_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await layerDocs(ctx.cdp, COPY_ID)) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, () => dumpFrames(ctx.cdp));
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(700);
}

/** The panel's own state, read from its document: `needs-tool` (the Get the tool button is shown), `ready` (the device bar is shown: the tool is there), or `loading`. */
export const PANEL_STATE = "(() => { const b = !!document.querySelector('[data-preview=\"status\"] button.pv__button'); const bar = !!document.querySelector('.pv__bar'); const note = document.querySelector('[data-preview=\"status\"]'); return JSON.stringify({ state: bar ? 'ready' : b ? 'needs-tool' : 'loading', note: note ? (note.innerText || '').replace(/\\s+/g, ' ').slice(0, 300) : '', problem: [...document.querySelectorAll('[data-problem=\"true\"]')].map((e) => (e.textContent || '').trim()).filter(Boolean).join(' | ') }); })()";
interface PanelState { state: "ready" | "needs-tool" | "loading"; note: string; problem: string }
const panelState = async (ctx: ExampleCtx): Promise<PanelState | undefined> => {
  const s = await inLayer<string>(ctx, PANEL_STATE);
  return s === undefined ? undefined : (JSON.parse(s) as PanelState);
};

const stateOf = async (ctx: ExampleCtx): Promise<string | undefined> => (await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id: COPY_ID }).catch(() => undefined))?.plugin.state;

// ---- step 1: the plugin and its OK card ----

/** The row: installs the copy, asserts the card's text from the manifest, presses it with the window in front, and waits for the plugin to run. */
export async function previewCardStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (process.platform !== "darwin") return notOnLinux(NOT_MAC);
  const { rpc } = ctx;
  const manifest = readManifest();
  const want = expectedCard(manifest);
  const folder = await buildCopy(join(ctx.root, "preview-src"));
  const installed = await rpc.request<{ id: string }>("plugin.install", { source: { from: "folder", path: folder } }, 90_000).catch((e: unknown) => fail(`plugin.install of the preview plugin failed: ${e instanceof Error ? e.message : String(e)}`));
  if (installed.id !== COPY_ID) fail(`the preview plugin installed as ${installed.id}, not ${COPY_ID}`);
  run.installed = true;
  const card = await until(`the ${COPY_ID} OK card`, 60_000, async () => (await rpc.request<{ cards: { id: string; kind: string; pluginId?: string }[] }>("card.list", {})).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === COPY_ID),
    async () => `no plugin-ok card for ${COPY_ID}; card.list: ${JSON.stringify(await rpc.request("card.list", {}).catch(() => null)).slice(0, 600)}`);
  const shown = (await rpc.request<{ card: unknown }>("card.get", { id: card.id })).card;
  const lines = cardLinesOf(shown);
  const problems = cardProblems(lines, want);
  for (const p of want.programs) row(`card programs_line=${lines.includes(p) ? `"${p}"` : "MISSING"}`);
  row(`card tool_line=${lines.includes(want.tool) ? `"${want.tool}"` : "DIFFERS"} named_in_lines=${lines.filter((l) => /^(Careful: |It )/.test(l) && /baguette/i.test(l)).length}`);
  if (problems.length > 0) fail(`the OK card's text is not as the manifest says: ${problems.join("; ")}`);
  // A headless build counts an app "in front" only after the test writes the front file; the card is pressed where the app drew it.
  ctx.setMainFront?.(true);
  try {
    await ctx.pressCard(`the ${COPY_ID} OK card`, (c) => c.id === card.id);
  } catch (e) {
    const listed = (await rpc.request<{ cards: unknown[] }>("card.list", {}).catch(() => ({ cards: [] as unknown[] }))).cards.find((c) => (c as { id?: string }).id === card.id);
    fail(`the OK card's press was refused: ${e instanceof Error ? e.message : String(e)}; card.list says ${JSON.stringify(listed ?? null).slice(0, 500)}`);
  }
  const placed = [...ctx.appLog().matchAll(new RegExp(`router: ${card.id} placed (\\w+)`, "g"))].at(-1)?.[1] ?? "not logged";
  row(`card pressed placed=${placed}`);
  await until(`${COPY_ID} running after its OK`, 60_000, async () => ((await stateOf(ctx)) === "running" ? true : undefined), async () => `plugin.get says ${JSON.stringify(await rpc.request("plugin.get", { id: COPY_ID }).catch(() => null)).slice(0, 400)}`);
  return `the plugin installed behind one OK card (placed ${placed}) that names xcrun, plutil and sips and names baguette in one line, as its manifest says; it runs after the press`;
}

// ---- step 2: the engine fetches the tool ----

/** The coding session's tab (the panel is for coding sessions), the bundled copy of the plugin off so its panel is the only one. */
async function codingTab(ctx: ExampleCtx): Promise<string> {
  const codeId = run.codeId ?? (await ensureCodingSession(ctx)) ?? fail("this run could not start a coding session");
  run.codeId = codeId;
  if (run.bundledOff !== true) {
    const off = await ctx.rpc.request("plugin.setEnabled", { id: "preview", enabled: false }, 30_000).then(() => "switched off", (e: unknown) => `not switched off: ${String((e as Error).message ?? e).slice(0, 200)}`);
    row(`bundled preview plugin ${off}`);
    run.bundledOff = true;
  }
  const press: Pressed = (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms);
  await toCodingSession(ctx.cdp, codeId, press);
  return codeId;
}

/** The row: the panel opened in a coding session, its Get the tool pressed, and what the engine placed read back and printed. */
export async function previewDownloadStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (process.platform !== "darwin") return notOnLinux(NOT_MAC);
  if (run.installed !== true) fail("needs the first row (the plugin is not installed)");
  const manifest = readManifest();
  const programName = manifest.host.outside.programs.find((p) => parseDownloadProgram(p) !== undefined) ?? "";
  const parsed = parseDownloadProgram(programName) ?? fail("the manifest names no download program");
  const d = manifest.downloads[parsed.name] ?? fail(`the manifest has no download ${parsed.name}`);
  const title = manifest.contributes.ui[0]?.title ?? fail("the manifest names no panel");
  try {
    return await fetchAndRead(ctx, parsed, d, title);
  } finally {
    await previewLeave(ctx);
  }
}

/** What is drawn and what the engine says, for a failure that must name why the panel never showed: every document's address, the toggles the window offers
 *  for panels, both plugins' state, and the engine's and the app's lines that name the plugin. */
async function diagnose(ctx: ExampleCtx): Promise<string> {
  const docs = (await ctx.cdp.documents().catch(() => [])).map((d) => d.url.slice(0, 90)).join(" | ");
  const toggles: string[] = [];
  for (const d of await treeDocs(ctx.cdp)) toggles.push(String(await ctx.cdp.evaluate(d.session, "[...document.querySelectorAll('[data-panel-option],[data-view]')].map((e) => (e.getAttribute('data-panel-option') || 'view:' + e.getAttribute('data-view')) + '=' + (e.getAttribute('aria-pressed') || '')).join(',')").catch(() => "?")));
  const plugin = async (id: string) => {
    const r = await ctx.rpc.request<{ plugin: { state?: string; enabled?: boolean; reason?: string } }>("plugin.get", { id }).catch((e: unknown): { plugin: { state?: string; enabled?: boolean; reason?: string } } => ({ plugin: { reason: String((e as Error).message ?? e) } }));
    return `state=${r.plugin.state ?? "?"} enabled=${String(r.plugin.enabled)} reason=${(r.plugin.reason ?? "none").slice(0, 200)}`;
  };
  const panel = (await Promise.all((await layerDocs(ctx.cdp, COPY_ID)).map((d) => ctx.cdp.evaluate(d.session, "(document.body ? document.body.innerHTML : '').replace(/\\s+/g, ' ').slice(0, 500)").catch((e: unknown) => `unreadable: ${String((e as Error).message ?? e).slice(0, 80)}`)))).join(" // ");
  const lines = `${ctx.daemonLog?.() ?? ""}\n${ctx.appLog()}`.split("\n").filter((l) => l.includes(COPY_ID) && !l.includes("[loop]")).slice(-14).map((l) => l.slice(0, 260));
  return `documents: ${docs}; toggles: ${toggles.join(" // ")}; plugin ${COPY_ID}: ${await plugin(COPY_ID)}; plugin preview: ${await plugin("preview")}; the panel's own document: ${panel || "none"}; lines naming it: ${lines.join(" ## ")}`;
}

/** The panel open in the coding session's tab: its toggle by the exact id (the bar's button or the menu's item), else by its title; the plugin's own document is the proof. */
async function openPanel(ctx: ExampleCtx, title: string, key: string): Promise<PanelState> {
  const view = `[data-view="${COPY_ID}#${key}"]`;
  const inTree = async (sel: string): Promise<boolean> => {
    for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(sel)})`).catch(() => false)) === true) return true;
    return false;
  };
  if (!(await inTree(view))) {
    const how = `the options page (${await openOwnPanel(ctx.cdp, title, 45_000).catch((e: unknown) => `failed: ${String((e as Error).message ?? e).slice(0, 200)}`)})`;
    row(`panel opened_by=${how}`);
  }
  return until("the preview panel's own document, showing a state", 90_000, async () => {
    const s = await panelState(ctx);
    return s === undefined || s.state === "loading" ? undefined : s;
  }, async () => {
    const why = await diagnose(ctx);
    row(`panel diagnosis ${why}`);
    return why.slice(0, 600);
  });
}

// Called only under previewDownloadStep's GitHub-hosted Mac guard. The panel does the
// boot, stream and shutdown. Never stop a simulator that was already running.
async function firstPicture(ctx: ExampleCtx) {
  const count = await inLayer<number>(ctx, "document.querySelectorAll('#pv-device option').length");
  if (!count) {
    row("picture unavailable: " + JSON.stringify(await panelState(ctx)));
    return;
  }
  const boot = !!await inLayer(ctx, "!!document.querySelector('[data-preview=boot]')");
  row("devices count=" + count + " boot_needed=" + boot);
  const started = Date.now();
  if (boot) return; // start the dedicated test device once the apps are down
  {
    const picture = await until("first decoded Simulator picture", 150_000, async () => {
      const state = await panelState(ctx);
      if (state?.problem) fail("preview startup: " + state.problem);
      return inLayer<string>(ctx, `(() => {
        const c = document.querySelector("canvas[data-preview=screen]");
        if (!c?.width || !c.height) return;
        const r = c.getBoundingClientRect();
        if (!r.width || !r.height) return;
        return JSON.stringify({ width: c.width, height: c.height, cssWidth: r.width, cssHeight: r.height });
      })()`);
    }, () => diagnose(ctx));
    row("picture ms_including_boot=" + (Date.now() - started) + " " + picture);
    const p = JSON.parse(picture);
    if (Math.abs(p.width * p.cssHeight / (p.height * p.cssWidth) - 1) > 0.01) fail("the picture is stretched: " + picture);
  }
}

async function fetchAndRead(ctx: ExampleCtx, parsed: { name: string; path: string }, d: PreviewManifest["downloads"][string], title: string): Promise<string> {
  const session = await codingTab(ctx);
  const key = readManifest().contributes.ui[0]?.key ?? fail("the manifest names no panel key");
  const first = await openPanel(ctx, title, key);
  const before: PanelState = first;
  if (before.state !== "needs-tool") fail(`the panel did not offer the tool before it was fetched: it said ${JSON.stringify(before)}`);
  row(`panel state_before=${before.state} note="${before.note}"`);

  const t0 = Date.now();
  await pressInLayer(ctx, "the panel's Get the tool button", "[data-preview=\"status\"] button.pv__button").catch((e: unknown) => fail(`the panel's one button in its status note (Get the tool; a copy's panel may show the string's key) was not found in the panel: ${String((e as Error).message ?? e).slice(0, 300)}; the panel said ${JSON.stringify(before)}`));
  row("panel pressed=Get the tool");
  let last: PanelState | undefined;
  await until("the panel after Get the tool", 10 * 60_000, async () => {
    const s = await panelState(ctx);
    if (s !== undefined) last = s;
    if (s !== undefined && s.problem !== "") fail(`download refused: the engine's words, as the panel shows them: ${s.problem}; placed so far: ${treeText(downloadNameFolder(ctx.home, COPY_ID, parsed.name))}`);
    return s !== undefined && s.state === "ready" ? s : undefined;
  }, async () => `the panel says ${JSON.stringify(last ?? null)}`);
  const ms = Date.now() - t0;
  row(`download ms=${ms} state=${last?.state ?? "?"} (the panel's own state after it)`);

  // What the engine placed and said: its stamp (written after the size and hash were checked) and its log line.
  const folder = downloadFolder(ctx.home, COPY_ID, parsed.name, d.sha256);
  const stamp = readStamp(folder);
  const matched = stamp.sha256 === d.sha256 && stamp.size === d.size;
  const logLine = (ctx.daemonLog?.() ?? "").split("\n").find((l) => /downloads: placed/.test(l) && l.includes(COPY_ID));
  row(`download check=${matched ? "matched" : "NOT MATCHED"} pinned_sha256=${d.sha256} pinned_size=${d.size} engine_stamp_sha256=${stamp.sha256 ?? "none"} engine_stamp_size=${stamp.size ?? "none"} engine_stamp_root=${stamp.root ?? "none"} stamp_files=${stamp.files ?? "?"}${stamp.why !== undefined ? ` ${stamp.why}` : ""} (read: the engine's stamp in the download's folder)`);
  row(`download engine_log=${logLine === undefined ? "no 'downloads: placed' line in the engine's log" : logLine.replace(/^\S+\s+/, "")}`);
  if (!matched) fail(`the engine's own record does not carry the pinned size and hash: ${JSON.stringify(stamp)}`);

  const files = join(folder, DOWNLOAD_FILES);
  row(`unpacked folder=${files} top-level: ${existsSync(files) ? showEntries(listFolder(files)) : "(missing)"}`);
  row(`unpacked tree (two levels): ${treeText(files)}`);
  const layout = layoutProblems(files, parsed.path);
  row(`unpacked program=${parsed.path} exists_and_executable=${layout.length === 0} manifest_root=${d.root ?? "none"}`);
  // The plugin has no path that runs the tool for its version (its host half only spawns the stream and runs boot/tap/swipe/type), and the row runs nothing itself.
  row("tool version=not shown");
  if (layout.length > 0) fail(`the unpacked layout differs from the manifest's (root ${d.root ?? "none"}, program ${parsed.path}): ${layout.join("; ")}`);
  await firstPicture(ctx);
  // Preserve the approved program and its resources before plugin removal clears
  // its store. This folder belongs solely to this run on the hosted Mac.
  if (onRunner() && process.platform === "darwin" && process.env.RUNNER_TEMP) {
    const checked = checkDownloadProgram(ctx.home, COPY_ID, parsed.name, d.sha256, parsed.path);
    helperCopy = mkdtempSync(join(process.env.RUNNER_TEMP, "preview-approved-"));
    cpSync(checked.folder, helperCopy, { recursive: true });
  }
  await closeOwnPanel(ctx.cdp, title, 30_000, `${COPY_ID}#${key}`);
  await until("the device preview tab closed", 15_000, async () => {
    for (const doc of await treeDocs(ctx.cdp)) {
      if (await ctx.cdp.evaluate(doc.session, `!!document.querySelector('button[data-panel-button]') && !document.querySelector('[data-panel-tab="${COPY_ID}#${key}"]')`).catch(() => false)) return true;
    }
    return undefined;
  });
  const reopened = await openPanel(ctx, title, key);
  if (reopened.state !== "ready" || reopened.problem !== "") fail(`device preview after reopening: ${JSON.stringify(reopened)}`);
  row("panel reopened with the device bar and the installed tool");
  // The model is scripted. The coding session, its tool discovery, caller identity, plugin host and simctl are real.
  // Booting waits for the desktop to exit, so the two don't compete for the runner's memory.
  const listed = await callTurn(ctx, session, "Simulator", { do: "list" });
  if (listed.result.isError || !/· iPhone .* · iOS .* · stopped/.test(listed.result.text)) fail("the coding session did not get a stopped iPhone from Simulator");
  row("simulator PASS the coding session listed the runner's simulators through its own tool");
  return `the engine fetched ${parsed.name} in ${ms} ms (the panel's state after: ${last?.state}), its stamp carries the pinned size ${d.size} and SHA-256, and ${parsed.path} is in the unpacked folder and executable`;
}

/** Puts the unit's own state back: the plugin removed and the bundled one on again. */
async function previewLeave(ctx: ExampleCtx): Promise<void> {
  if (run.installed === true) {
    const r = await ctx.rpc.request<{ card?: string }>("plugin.remove", { id: COPY_ID }).catch(() => undefined);
    if (r?.card !== undefined) await ctx.approveCard(r.card).catch(() => undefined);
    run.installed = false;
  }
  if (run.bundledOff === true) {
    await ctx.rpc.request("plugin.setEnabled", { id: "preview", enabled: true }, 30_000).catch(() => undefined);
    run.bundledOff = false;
  }
}
