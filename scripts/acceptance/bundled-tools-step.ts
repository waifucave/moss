// The bundled tools' smoke: every tool a bundled plugin offers a bot is called once, harmlessly, on the real path (the
// fake model's tool_use, the core's turn loop, the plugin host, the plugin's own host half and the API calls it makes).
// No answer may be the plugin host's "not served on this computer", a ContractError, a call the catalog marks not
// served yet, or a member the plugin API doesn't have: each of those is a bundled plugin calling into a core that doesn't
// serve it. A tool that needs something the run doesn't have may answer with an honest refusal, and each such refusal
// is named here (HONEST), so no other error passes.
//
// The tools come from the plugins' own sources (their names) and every bundled manifest's `mcpServers` (so a server
// added to a bundled plugin without a line here fails the step). A plugin the registry doesn't run in this run offers no
// server: none of its tools may reach the bot, and it isn't called. That is a plugin carrying lane B's mark
// (`availability` `not-yet`), one whose `platforms` leave out this computer (`platformsOff`, as the registry reads it),
// and one that names a helper app its folder doesn't hold (the registry's validation refuses it: a source run stages the
// source folder, which builds no helper app, so the plugin is invalid there). Which folder is judged is the one the engine
// under test loads: a packaged run's copy of the bundle's plugins (`<run>/pkg/Resources/plugins`, `packagedCore()` in run.ts)
// for the plugins it holds, the source folder for the rest. A server whose process starts a helper app at its first call
// (it names `${helperSocket}`) is checked to be offered and NEVER called: the call would start the helper app, and macOS's
// permission prompts, on the machine running the try. The web tools reach only the run's fake search backend
// and its loopback outside world (fake-exa.ts); with no such seam they aren't called, and the step says so.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { STAGE_TOOLS } from "../../plugins/alpha/server/tools";
import { FIGURE_TOOLS } from "../../plugins/moss/plugins/character/server/tools";
import { TOOLS as MOCHI_TOOLS } from "../../plugins/mochi-maker/host/tools";
import { SCENE_TOOLS } from "../../plugins/scene/host/tools";
import { FILE_TOOLS } from "../../plugins/scene-files/host/tools";
import { WEB_TOOLS } from "../../plugins/moss/plugins/web/src/tools";
import { TOOLS as BUILDER_TOOLS, TOOL_NEW } from "../../plugins/moss/plugins/plugin-builder/src/tools";
import { TOOLS as CREATIVE_TOOLS } from "../../plugins/creative/host/tools";
import { TOOLS as WHITEBOARD_TOOLS } from "../../plugins/whiteboard/host/tools";
import { TOOLS as OFFICE_TOOLS } from "../../plugins/office/host/tools";
import { tools as PREVIEW_TOOLS } from "../../plugins/preview/host/tools";
import { TOOLS as MEDIA_TOOLS } from "../../plugins/media/host/tools";
import { TOOLS as PICTURE_TOOLS } from "../../plugins/moss/plugins/pictures/host/index";
import { bridgeShortName } from "../../packages/core/src/agents/plugin-reach";
import { platformsOff } from "../../packages/core/src/contracts/plugin-registry-rules";
import { thisPlatform } from "../../packages/core/src/registry/core";
import { callTurn, type ExampleCtx } from "./example-steps";
import { FAKE_PUBLIC_SITE } from "./fake-exa";
import { setUpCardOpensItsSteps } from "./set-up-step";

export const BUNDLED_TOOLS_STEP = "every tool a bundled plugin offers a bot answers one harmless call: none is \"not served on this computer\", a ContractError or a call the core doesn't serve; a refusal is an honest one this step names";

const PLUGINS = resolve(import.meta.dir, "..", "..", "plugins");

/** Each bundled plugin's MCP server, by `<plugin>/<server>`, with the names of the tools it lists. */
const SERVERS: Record<string, readonly string[]> = {
  "alpha/stage": STAGE_TOOLS.map((t) => t.name),
  "mochi-maker/editor": MOCHI_TOOLS.map((t) => t.name),
  "moss/character/figure": FIGURE_TOOLS.map((t) => t.name),
  "moss/plugin-builder/builder": BUILDER_TOOLS.map((t) => t.name),
  "scene/scene": SCENE_TOOLS.map((t) => t.name),
  "scene-files/scene-files": FILE_TOOLS.map((t) => t.name),
  "moss/web/web": WEB_TOOLS.map((t) => t.name),
  "office/office": OFFICE_TOOLS.map((t) => t.name),
  "creative/creative": CREATIVE_TOOLS.map((t) => t.name),
  "whiteboard/whiteboard": WHITEBOARD_TOOLS.map((t) => t.name),
  "preview/preview": PREVIEW_TOOLS.map((t) => t.name),
  "media/media": MEDIA_TOOLS.map((t) => t.name),
  "moss/pictures/pictures": PICTURE_TOOLS.map((t) => t.name),
  // Named so its tools are checked: never offered where its plugin isn't run, and offered but never called where it is (a
  // call would start its helper app; see `bundledServers` and `startsHelper`). It gets no entry in INPUTS.
  "moss/opensky/opensky": ["js", "js_reset"],
  // OpenSky on Linux and Windows: no helper app, so its tools are called, with the harmless
  // inputs below.
  "moss/opensky-browser/opensky": ["js", "js_reset"],
};
const WEB: ReadonlySet<string> = new Set(WEB_TOOLS.map((t) => t.name));
/** Servers only a bot is offered: not called in a code session. */
const BOTS_ONLY: ReadonlySet<string> = new Set(["alpha/stage"]);

/** One harmless call per tool: it reads, or changes only a display (Alpha's room, the avatar), and undoes what it pins. */
const INPUTS: Record<string, Record<string, unknown>> = {
  // Refused before any image model is asked, so the smoke can never draw or spend.
  GenerateImage: { prompt: "" },
  WhiteboardRead: {},
  WhiteboardEdit: { diagram: ["Draft -> Read"] },
  WhiteboardExport: { output: "acceptance-smoke.svg" },
  DataPageRead: {},
  DataPageEdit: { data: { columns: ["Books"], rows: [[2]] } },
  stage_status: {},
  set_scene: { scene: "meadow" },
  set_mood: { mood: "calm" },
  pin_note: { text: "acceptance smoke" },
  unpin_note: { handle: "all" },
  celebrate: {},
  set_expression: { name: "acceptance-smoke" },
  play_motion: { name: "acceptance-smoke" },
  toggle_outfit: { part: "acceptance-smoke", on: true },
  figure_status: {},
  // The 3D scene: read, add a small sphere, change it, take it away; the picture and the export need an open 3D panel.
  scene_read: {},
  scene_add: { kind: "sphere", name: "acceptance-smoke" },
  scene_transform: { ref: "acceptance-smoke", position: [0, 1, 0] },
  scene_rename: { ref: "acceptance-smoke", name: "acceptance-smoke" },
  scene_reparent: { ref: "acceptance-smoke", parent: null },
  scene_set_visible: { ref: "acceptance-smoke", visible: true },
  scene_set_material: { ref: "acceptance-smoke", color: "#808080" },
  scene_remove: { ref: "acceptance-smoke" },
  scene_clear: {},
  scene_look: {},
  scene_export: { path: "home/acceptance/scene-smoke.glb" },
  scene_add_model: { path: "home/acceptance/none.glb" },
  scene_decimate: { node: "acceptance-smoke", ratio: 0.5 },
  scene_paint: { node: "acceptance-smoke", color: "#808080" },
  scene_rig: { node: "acceptance-smoke" },
  scene_pose: { node: "acceptance-smoke", settle: true },
  scene_pose_reset: { node: "acceptance-smoke" },
  // OpenSky's js (Linux's and Windows' harmless call: it writes a line and nothing else; the Mac
  // OpenSky server is never called, as its call would start its helper app).
  js: { code: "nodeRepl.write('acceptance smoke')" },
  js_reset: {},
  WebSearch: { query: "acceptance smoke" },
  WebFetch: { url: `https://${FAKE_PUBLIC_SITE}/article` },
  // It returns a template's files and writes nothing (plugins/moss/plugins/plugin-builder/src/tools.ts).
  [TOOL_NEW]: { template: "theme", id: "acceptance-smoke", name: "Acceptance smoke" },
  // The Mochi Maker tools reach the editor in a panel of the session; the run opens none, so each reads or asks for nothing
  // that changes a model (an empty run, a history read, an undo of no step the run made).
  mochi_status: {}, mochi_describe: {}, mochi_query: {}, mochi_history: {}, mochi_validate: {}, mochi_evaluate: {},
  mochi_diff: { from: 1 }, mochi_render: {}, mochi_sweep: { parameter: "ParamAngleX", values: [0] },
  mochi_run: { label: "acceptance smoke", commands: [], dryRun: true },
  mochi_undo: { steps: 1 }, mochi_redo: { steps: 1 },
  mochi_export: { into: "acceptance-smoke" }, mochi_export_movie: { motion: "acceptance-smoke", into: "acceptance-smoke" },
  // The Office tools with no Office panel open (plugins/office/host/tools.ts): each reads, or is refused before it reaches
  // anything (OfficeOpen of a .txt is refused by its name, before any file is read).
  OfficeStatus: {},
  OfficeOpen: { path: "acceptance-smoke.txt" },
  OfficeCommands: { app: "sheets" },
  OfficeInspect: { app: "sheets" },
  OfficeExecute: { app: "sheets", command: "acceptance.smoke" },
  OfficeRequest: { app: "sheets", method: "acceptance.smoke" },
  OfficeScreenshot: { app: "sheets" },
  OfficeSave: { app: "sheets" },
  // The Creative tools with no Creative panel open (plugins/creative/host/tools.ts): each reads, or is refused before it reaches anything.
  CreativeStatus: {},
  CreativeOpen: { path: "acceptance-smoke.txt" },
  CreativeCommands: { app: "pdf" },
  CreativeInspect: { app: "pdf" },
  CreativeExecute: { app: "pdf", command: "acceptance.smoke" },
  CreativeRequest: { app: "pdf", method: "acceptance.smoke" },
  CreativeScreenshot: { app: "pdf" },
  CreativeSave: { app: "pdf" },
  // The Photo tools (no panel): a read, or refused before the program is asked for (a .txt isn't a picture; no picture is open).
  PhotoStatus: {},
  PhotoOpen: { path: "acceptance-smoke.txt" },
  PhotoCommands: {},
  PhotoInspect: {},
  PhotoExecute: { command: "acceptance.smoke" },
  PhotoSave: {},
  // The Media tools with no Media panel open, Video or Motion (plugins/media/host/tools.ts): each reads, or is refused before it reaches anything.
  MediaStatus: {},
  MediaOpen: { path: "acceptance-smoke.txt" },
  MediaCommands: {},
  MediaInspect: {},
  MediaExecute: { command: "acceptance.smoke" },
  MediaSave: {},
  MediaScreenshot: {},
  MediaExport: { format: "gif", path: "acceptance-smoke.gif" },
  // The Photo library tools with no panel open (plugins/creative/host/library.ts): a read, or refused before anything is asked of an editor (a .txt isn't a photo).
  LibraryStatus: {},
  LibraryAdd: { path: "acceptance-smoke.txt" },
  LibraryList: {},
  LibraryInspect: { id: 1 },
  LibraryCommands: { search: "rate" },
  LibraryExecute: { command: "acceptance.smoke" },
  LibraryExport: { id: 1, path: "acceptance-smoke.jpg" },
  LibraryBackup: { path: "acceptance-smoke.zip" },
  LibraryRestore: { path: "acceptance-smoke.zip" },
};

/** The honest refusals a harmless call may get, by tool: the avatar plugin's tools (plugins/moss/plugins/character/server)
 *  say so when no avatar is shown for the session, or when the model shown has no such name. */
const HONEST: Record<string, RegExp> = {
  GenerateImage: /Say what the picture should show/,
  WhiteboardRead: /Open one whiteboard panel in this session/,
  WhiteboardEdit: /Open one whiteboard panel in this session/,
  WhiteboardExport: /Open one whiteboard panel in this session/,
  DataPageRead: /Open one datapage panel in this session/,
  DataPageEdit: /Open one datapage panel in this session/,
  set_expression: /no avatar is shown|this model has no expression|nothing is drawing the figure/,
  play_motion: /no avatar is shown|this model has no motion|nothing is drawing the figure|doesn't do motions/,
  toggle_outfit: /no avatar is shown|this model has no outfit part|nothing is drawing the figure|doesn't do outfits/,
  figure_status: /no avatar is shown/,
  // The Mochi Maker tools say so when no Mochi Maker panel is open for the session (the run opens none).
  ...Object.fromEntries(MOCHI_TOOLS.map((t) => [t.name, /Open the Mochi Maker panel in MOSS Code/])),
  // The Office tools when no Office panel is open, or its editor isn't downloaded or started.
  ...Object.fromEntries(["OfficeOpen", "OfficeCommands", "OfficeInspect", "OfficeExecute", "OfficeRequest", "OfficeScreenshot", "OfficeSave"].map((t) => [t, /panel isn't open|isn't downloaded yet|still (?:downloading|starting)|open but not showing|no Office editor opens|document is open without the panel|panel showing/])),
  // The Creative tools when no Creative panel is open, or its editor isn't downloaded or started.
  ...Object.fromEntries(["CreativeOpen", "CreativeCommands", "CreativeInspect", "CreativeExecute", "CreativeRequest", "CreativeScreenshot", "CreativeSave"].map((t) => [t, /panel isn't open|isn't downloaded yet|still (?:downloading|starting)|open but not showing|no Creative editor opens/])),
  // The Photo tools say so when the program that comes with MOSS isn't there (a run from source that staged none), no picture is open, or the file isn't one it opens.
  ...Object.fromEntries(["PhotoOpen", "PhotoCommands", "PhotoInspect", "PhotoExecute", "PhotoSave"].map((t) => [t, /program it edits pictures with is missing|no picture is open|doesn't open \.txt files|doesn't exist/])),
  // The Media tools when no Media panel is open (with two editors and none named, the answer says so), or the editor isn't downloaded or started.
  ...Object.fromEntries(["MediaOpen", "MediaCommands", "MediaInspect", "MediaExecute", "MediaSave", "MediaScreenshot", "MediaExport"].map((t) => [t, /no Media panel is open|panel isn't open|isn't downloaded yet|still (?:downloading|checking|starting)|open but not showing|no Media editor takes/])),
  // The Photo library tools when its panel isn't open, or its editor isn't downloaded or started; a call that never reaches the panel says what it takes.
  ...Object.fromEntries(["LibraryAdd", "LibraryList", "LibraryInspect", "LibraryCommands", "LibraryExecute", "LibraryExport", "LibraryBackup", "LibraryRestore"].map((t) => [t, /panel isn't open|isn't downloaded yet|still (?:downloading|starting)|open but not showing|takes \.jpg/])),
  // The 3D tools that need the panel's view say so when no panel is open (plugins/scene/host/tools.ts).
  scene_look: /Open the 3D panel to let me look/,
  scene_export: /Open the 3D panel to let me export/,
  // The 3D files plugin names the file it could not find (plugins/scene-files/host/tools.ts).
  scene_add_model: /There is no file there|I can't reach that file/,
  // The mesh tools resolve the node first (the smoke sphere is gone by then) and then ask the panel.
  scene_decimate: /Open the 3D panel to let me edit a mesh|no node "acceptance-smoke"/,
  scene_paint: /Open the 3D panel to let me edit a mesh|no node "acceptance-smoke"/,
  // The pose tools likewise (plugins/scene/host/pose-tools.ts).
  scene_rig: /Open the 3D panel to let me rig or pose a figure|no node "acceptance-smoke"|not a figure/,
  scene_pose: /Open the 3D panel to let me rig or pose a figure|no node "acceptance-smoke"|not a figure/,
  scene_pose_reset: /Open the 3D panel to let me rig or pose a figure|no node "acceptance-smoke"|not a figure/,
};

/** What a bundled plugin calling into a core that doesn't serve the call looks like. */
const NOT_SERVED = /not served on this computer|ContractError|isn't available yet|doesn't exist in the plugin API|is a component's alone/;

class Failed extends Error {}
const fail = (m: string): never => { throw new Failed(m); };

/** For a failure message: each `mcp__<server>__` prefix the requests declared (`body.tools`, with how many deferred) and offered
 *  callable (`tools`, the declared list with the conversation's additions and removals applied), per request, newest last. */
function serverShapes(ctx: ExampleCtx): string {
  const out: string[] = [];
  for (const [i, r] of ctx.requests().entries()) {
    const declared = ((r.body as { tools?: { name: string; defer_loading?: boolean }[] } | undefined)?.tools ?? []).filter((t) => t.name.startsWith("mcp__moss_"));
    const servers = [...new Set(declared.map((t) => t.name.split("__")[1]!))];
    const part = servers.map((k) => `${k.slice(5, 9)}: declared ${declared.filter((t) => t.name.startsWith(`mcp__${k}__`)).length} (${declared.filter((t) => t.name.startsWith(`mcp__${k}__`) && t.defer_loading === true).length} deferred), callable ${r.tools.filter((t) => t.startsWith(`mcp__${k}__`)).length}`);
    if (part.length > 0) out.push(`#${i} ${part.join(" / ")}`);
  }
  return out.slice(-6).join(" | ");
}

/** One bundled MCP server, as `<plugin>/<server>`: why its plugin runs no server in this run (`notOffered`, undefined when it
 *  does), and whether the engine takes a helper lease at its first call (`startsHelper`), so a call to it is never made
 *  here. That is the engine's own test (stdio-mcp.ts `pluginStdioPrepare`, which asks `guard.helper(pluginId)`, that is
 *  `helperOwnerOf` in registry/plugin-helper.ts): a stdio server of a plugin that brings a helper app (`helper.bin` for
 *  darwin-arm64, a top-level plugin's or a child of MOSS's own tree), or that uses another plugin's (`helper.of`, while
 *  that owner lists it in `helper.clients`); or a server that names `${helperSocket}` or `${helperData}`. */
export interface BundledServer { key: string; notOffered?: string; startsHelper?: true }

/** Every bundled manifest's MCP servers, each with why its plugin runs no server in this run, or undefined when it does: it
 *  carries lane B's mark (`availability.status: "not-yet"`: listed on the Plugins page, never started), its `platforms`
 *  leave out this computer (the registry's `platformsOff`, over its own manifest, else its top plugin's), it is a part that
 *  is off until the person connects it (`enabledByDefault: false`), or it names a
 *  helper app its folder doesn't hold (invalid, as the registry's tree validation finds it). The folders read are the
 *  engine's: `roots.bundle` (a packaged run's copy of the bundle's plugins) for each top plugin it holds, else
 *  `roots.source` (the repository's `plugins/`). */
export function bundledServers(platform: string = thisPlatform(), roots: { source?: string; bundle?: string } = {}): BundledServer[] {
  type Entry = { when?: { os?: string[] }; type?: unknown; command?: unknown; args?: unknown; env?: unknown };
  type M = { enabledByDefault?: unknown; availability?: { status?: string }; platforms?: unknown; helper?: { bin?: Record<string, unknown>; part?: unknown; clients?: unknown; of?: unknown }; contributes?: { mcpServers?: Record<string, Entry> } };
  const source = roots.source ?? PLUGINS;
  const names = (v: unknown): boolean => /\$\{helper(Socket|Data)\}/.test(JSON.stringify(v ?? null));
  // Every plugin first, by its id (`moss/opensky`), so a client finds its owner's manifest.
  const plugins = new Map<string, { folder: string; m: M; top: M | undefined }>();
  const visit = (folder: string, id: string, top: M | undefined) => {
    const file = join(folder, "moss.json");
    if (!existsSync(file)) return;
    const m = JSON.parse(readFileSync(file, "utf8")) as M;
    plugins.set(id, { folder, m, top });
    const children = join(folder, "plugins");
    if (existsSync(children)) for (const d of readdirSync(children)) visit(join(children, d), `${id}/${d}`, top ?? m);
  };
  const tops = new Set([...readdirSync(source), ...(roots.bundle !== undefined && existsSync(roots.bundle) ? readdirSync(roots.bundle) : [])]);
  for (const d of tops) visit(roots.bundle !== undefined && existsSync(join(roots.bundle, d, "moss.json")) ? join(roots.bundle, d) : join(source, d), basename(d), undefined);
  // `helperBinOf`: the helper app of a top-level plugin or a child of MOSS's own tree.
  const ownsHelper = (id: string): boolean => {
    const parent = id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : undefined;
    if (parent !== undefined && parent !== "moss") return false;
    const h = plugins.get(id)?.m.helper;
    return typeof h?.bin?.["darwin-arm64"] === "string" || (parent === "moss" && typeof h?.part === "string");
  };
  // `helperOwnerOf`: its own helper, or the one of the owner `helper.of` names while that owner lists it in `helper.clients`.
  const hasHelper = (id: string): boolean => {
    if (ownsHelper(id)) return true;
    const of = plugins.get(id)?.m.helper?.of;
    if (typeof of !== "string" || of === id || !ownsHelper(of)) return false;
    const clients = plugins.get(of)?.m.helper?.clients;
    return Array.isArray(clients) && clients.includes(id);
  };
  const out: BundledServer[] = [];
  for (const [id, { folder, m, top }] of plugins) {
    const missingApp = Object.values(m.helper?.bin ?? {}).find((bin) => typeof bin === "string" && !existsSync(join(folder, bin)));
    const why = m.availability?.status === "not-yet" ? "not available yet"
      : platformsOff({ manifest: m as never }, top === undefined ? undefined : { manifest: top as never }, platform) !== undefined ? `not for this computer (${platform})`
      // A part of MOSS's own the person connects or sets up first: nothing of it runs before.
      : top !== undefined && m.enabledByDefault === false ? "off until the person connects it"
      // A part of MOSS's own app: what serves its tools is the runtime the release fetches, which a run from source may not have.
      : typeof m.helper?.part === "string" && !existsSync(join(folder, "runtime")) ? "its runtime isn't fetched in this run"
      : missingApp !== undefined ? `its helper app ${String(missingApp)} isn't built in this run`
      : undefined;
    for (const [server, entry] of Object.entries(m.contributes?.mcpServers ?? {})) {
      const starts = (entry.type === "stdio" && hasHelper(id)) || names([entry.command, entry.args, entry.env]);
      // Same server-level platform gate as PluginMcp's host entries, in addition to the plugin's own.
      const os = platform.startsWith("darwin-") ? "macos" : platform.startsWith("windows-") ? "windows" : "linux";
      const reason = why ?? (entry.when?.os?.length && !entry.when.os.includes(os) ? "not for this computer (" + platform + ")" : undefined);
      out.push({ key: `${id}/${server}`, ...(reason === undefined ? {} : { notOffered: reason }), ...(starts ? { startsHelper: true as const } : {}) });
    }
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

/** Whether `name`, a tool as a session is offered it, is `tool` of `server`: `mcp__<server>__<tool>` as a bot has it, or
 *  `…__<server>__<tool>` through an agent session's bridge (`<server>__<tool>`), or the bridge's short form for a name
 *  past its length cap (`bridgeShortName`, agents/plugin-reach.ts: tried for every digit count it may take). A tool of
 *  another server that happens to share the tool's name is not it. */
export function serverToolNamed(name: string, server: string, tool: string): boolean {
  if (name === `mcp__${server}__${tool}` || name.endsWith(`__${server}__${tool}`)) return true;
  for (let digits = 6; digits <= 16; digits += 2) if (name.endsWith(`__${bridgeShortName(server, tool, digits)}`)) return true;
  return false;
}

// Only the built-in moss tree uses plain names. Other top-level plugins
// use the engine's plugin-id/server namespace, including the preview bridge.
export function serverOf(key: string): string {
  return key.startsWith("moss/") ? key.slice(key.lastIndexOf("/") + 1) : key.replaceAll("/", "-");
}

/** The smoke, on the code session the run's window opens on (run.ts `uiRowRunners`): every bundled tool but Alpha's stage's,
 *  which is a bot's own (BOTS_ONLY).
 *  `web` says whether the run's fake search backend is there (or why not). */
export async function bundledToolsStep(ctx: ExampleCtx, session: string, web: true | string): Promise<string> {
  // A packaged run's engine loads the plugins of the bundle's copy (`packagedCore()` puts them at <run>/pkg/Resources/plugins).
  const bundle = join(ctx.root, "pkg", "Resources", "plugins");
  const all = bundledServers(thisPlatform(), existsSync(bundle) ? { bundle } : {});
  // A plugin that isn't run offers no server: its tools must not reach the bot. Every other bundled server is called, but
  // one that starts a helper app at its first call: that call would start the app, and macOS's permission prompts, on this
  // machine. Its tools are checked to be offered, and no call is made.
  const marked = all.filter((s) => s.notOffered !== undefined).map((s) => s.key);
  const servers = all.filter((s) => s.notOffered === undefined).map((s) => s.key);
  // Simulator and its input helper run only in the GitHub-hosted preview-device unit.
  // Like the helper app, check every tool name on the bridge here without invoking it.
  const offeredOnly = new Set(all.filter((s) => s.notOffered === undefined && (s.startsHelper === true || s.key === "preview/preview")).map((s) => s.key));
  const unknown = servers.filter((s) => SERVERS[s] === undefined);
  if (unknown.length > 0) fail(`a bundled plugin's MCP server this step doesn't call: ${unknown.join(", ")} (add its tools to SERVERS and a harmless call each to INPUTS)`);
  const gone = Object.keys(SERVERS).filter((s) => !servers.includes(s) && !marked.includes(s));
  if (gone.length > 0) fail(`SERVERS names a server no bundled manifest has: ${gone.join(", ")}`);
  // Alpha's stage server is her own (scope bots, lane MC2's until her figure is a pack): MOSS Code's run calls every other
  // bundled tool in its code session, and her stage's are proved where she has a tab.
  const botsOnly = servers.filter((s) => BOTS_ONLY.has(s));
  const tools = servers.filter((s) => !BOTS_ONLY.has(s) && !offeredOnly.has(s)).flatMap((s) => SERVERS[s] ?? []);
  // A marked server's tools must not be offered — unless a running server offers the same tool under the same
  // bridge name: two plugins can share one server name (moss/opensky and moss/opensky-browser both serve
  // `opensky`, on disjoint platforms), and the offered name carries only that server name, not the plugin.
  const runningTools = new Set(servers.flatMap((s) => (SERVERS[s] ?? []).map((tool) => `${serverOf(s)}:${tool}`)));
  const unoffered = marked.flatMap((s) => (SERVERS[s] ?? []).map((tool) => ({ server: serverOf(s), tool }))).filter((u) => !runningTools.has(`${u.server}:${u.tool}`));
  const noInput = tools.filter((t) => INPUTS[t] === undefined);
  if (noInput.length > 0) fail(`no harmless call for ${noInput.join(", ")} (add one to INPUTS)`);

  const lines: string[] = [];
  const problems: string[] = [];
  // Before any deliberate refusal below, check the fresh home's actual registry, including
  // the client-only renderers and panel plugins which cannot be exercised by an MCP call.
  const editors = ["creative", "media", "office", "scene", "scene-files", "mochi-maker", "preview", "whiteboard",
    "moss/vrm", "moss/live2d", "moss/character", "moss/alpha-figure", "moss/canvas",
    "moss/panel", "moss/panel-files", "moss/panel-diff", "moss/panel-terminal"];
  for (const id of editors) {
    const { plugin } = await ctx.rpc.request<{ plugin: {
      state: string; reason?: string; issues: { severity: string; code: string }[]; logTail: string[];
    } }>("plugin.get", { id });
    const errors = plugin.issues.filter((issue) => issue.severity === "error").map((issue) => issue.code);
    const logged = plugin.logTail.filter((line) => /\b(?:error|fatal|uncaught exception)\b/i.test(line)).length;
    const detail = `${id} ${plugin.state}, validation errors ${errors.join(", ") || "none"}, error lines ${logged}`;
    console.error(`acceptance: ${detail}`);
    if (plugin.state !== "running" || errors.length || logged) problems.push(`${detail} ${plugin.reason ?? ""}`);
  }
  const from = ctx.requests().length;
  for (const tool of tools) {
    if (WEB.has(tool) && web !== true) {
      lines.push(`${tool} not called (${web})`);
      continue;
    }
    const r = await callTurn(ctx, session, tool, INPUTS[tool]!).catch((err: unknown) => {
      problems.push(`${tool}: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    });
    if (r === undefined) continue;
    const text = r.result.text.replace(/\s+/g, " ").trim();
    const cards = r.cards.length > 0 ? `, ${r.cards.length} card(s): ${r.cards.join("; ").slice(0, 160)}` : ", no card";
    if (NOT_SERVED.test(text)) problems.push(`${r.called} answered as a call the core doesn't serve: ${text.slice(0, 300)}`);
    else if (r.result.isError && !(HONEST[tool]?.test(text) ?? false)) problems.push(`${r.called} failed: ${text.slice(0, 300)}`);
    else lines.push(`${r.called} ${r.result.isError ? "refused honestly" : "answered"} (${text.slice(0, 80)}${text.length > 80 ? "…" : ""})${cards}`);
  }
  // What the session was offered, from the turns this step ran: no tool of a plugin that isn't run among them, by the
  // server-qualified name, so another server's tool of the same name can't trip it.
  const offered = new Set(ctx.requests().flatMap((r) => r.tools));
  const leaked = [...offered].filter((name) => unoffered.some((u) => serverToolNamed(name, u.server, u.tool)));
  if (leaked.length > 0) problems.push(`a plugin listed as not available offered ${leaked.join(", ")}`);
  // A server that starts a helper app: its tools are offered as the engine offers them (declared in a request this step's
  // turns sent, deferred or not), and none is called.
  const declared = new Set(ctx.requests().slice(from).flatMap((r) => [...r.tools, ...(((r.body as { tools?: { name: string }[] } | undefined)?.tools) ?? []).map((t) => t.name)]));
  const notCalled: string[] = [];
  for (const key of offeredOnly) {
    for (const tool of SERVERS[key] ?? []) {
      if ([...declared].some((name) => serverToolNamed(name, serverOf(key), tool))) notCalled.push(`${serverOf(key)}__${tool}`);
      else problems.push(`${key}'s ${tool} was not offered to the session (the helper is checked by name only)`);
    }
  }
  await setUpCardOpensItsSteps(ctx, session).then((line) => lines.push(line), (err: unknown) => problems.push(err instanceof Error ? err.message : String(err)));
  if (problems.length > 0) problems.push(`the bridge servers in the requests this step sent: ${serverShapes(ctx)}`);
  if (problems.length > 0) fail(`${problems.join(" | ")}${lines.length > 0 ? ` (the rest: ${lines.join("; ")})` : ""}`);
  return `${tools.length} bundled tools from ${servers.filter((x) => !BOTS_ONLY.has(x) && !offeredOnly.has(x)).join(", ")}${botsOnly.length > 0 ? ` (not called here, a bot's own: ${botsOnly.join(", ")})` : ""}: ${lines.join("; ")}${offeredOnly.size > 0 ? `; offered, not called here (helper app or Simulator): ${notCalled.join(", ")}` : ""}${marked.length > 0 ? `; not offered (not run here): ${all.filter((x) => x.notOffered !== undefined).map((x) => `${x.key} (${x.notOffered})`).join(", ")}` : ""}`;
}
