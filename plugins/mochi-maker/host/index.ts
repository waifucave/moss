// The host half of Mochi Maker (its `host.entry`): the `editor` MCP server, whose tools reach the panel open for the call's
// session, and what the panel calls (`ui`): its registration, its answers, the recent projects and the auto-saved copies.
//
// Exports (the plugin SDK's `HostModule` and handlers):
//   start(api) / stop()    the data folder and the relay to the panels
//   mcp.editor             the `mochi_*` tools (tools.ts)
//   ui                     what the panel calls: register, unregister, ack, decline, reply, prepareEditor, recent*, autosave*
import { serveMcp, type McpServerTransport } from "./mcp";
import { PanelRelay } from "./relay";
import { PluginData } from "./store";
import { runTool, TOOLS } from "./tools";
import { filesFromWire, filesToWire, fromBase64, type WireFiles } from "../shared/blobs";
import type { PanelReply } from "../shared/protocol";

/** The parts of the plugin API this half uses. */
export interface MochiHostApi {
  readonly ui: { send(event: string, data?: unknown): void };
  readonly storage: { readonly dataFolder?: string };
  /** The engine's fetch of the editor's web build (the manifest's `downloads`), where this build has it. */
  readonly downloads?: { fetch(name: string): Promise<unknown> };
  /** The `files` capability: a file in a folder the person picked (a grant), which a page can't write whole past 1 MB. */
  readonly files?: { write(path: string, data: Uint8Array, opts?: { createDirs?: boolean }): Promise<void> };
}

const INSTRUCTIONS = [
  "These tools drive the Mochi Maker editor open in the Mochi Maker panel of this MOSS Code session.",
  "The person sees every change land and can undo it. While they edit, a change fails with control_held: wait and run it again.",
  "Start with mochi_status and mochi_describe, read with mochi_query, change with mochi_run, look with mochi_render.",
].join(" ");

let api: MochiHostApi | undefined;
let data: PluginData | undefined;
let relay: PanelRelay | undefined;
/** The API the MCP server was given: the host runs each tool call inside its call, so `ui.send` through it carries the call's session. */
let callApi: MochiHostApi | undefined;

const ready = (): { api: MochiHostApi; relay: PanelRelay } => {
  if (api === undefined || relay === undefined) throw new Error("Mochi Maker's host half isn't started yet");
  return { api, relay };
};
const store = (): PluginData => {
  if (data === undefined) throw new Error("Mochi Maker has no data folder");
  return data;
};

export function start(a: MochiHostApi): void {
  api = a;
  data = a.storage.dataFolder === undefined ? undefined : new PluginData(a.storage.dataFolder);
  relay = new PanelRelay({ send: (event, value) => (callApi ?? ready().api).ui.send(event, value) });
}

export function stop(): void {
  api = undefined;
  data = undefined;
  relay = undefined;
  callApi = undefined;
}

export const mcp = {
  async editor(transport: McpServerTransport, a?: MochiHostApi): Promise<void> {
    if (a !== undefined) callApi = a;
    await serveMcp(transport, { name: "mochi", version: "1.0.0", instructions: INSTRUCTIONS, tools: TOOLS, call: (name, args) => runTool(name, args, ready().relay) });
  },
};

const str = (v: unknown, max = 256): string => {
  if (typeof v !== "string" || v === "" || v.length > max) throw new Error("expected a short text");
  return v;
};
const rec = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** What the panel calls (`host.call(name, args)`), by name. */
export const ui = {
  register: (a: unknown) => { ready().relay.register(str(rec(a).peer)); },
  unregister: (a: unknown) => { ready().relay.unregister(str(rec(a).peer)); },
  ack: (a: unknown) => { ready().relay.ack(str(rec(a).id)); },
  decline: (a: unknown) => { ready().relay.decline(str(rec(a).id), str(rec(a).peer)); },
  reply: (a: unknown) => { ready().relay.reply(str(rec(a).id), rec(a).reply as PanelReply); },
  /** Has the engine fetch the editor's web build, once; the panel loads it from its own layer afterwards. */
  prepareEditor: async () => {
    // Feature-tested with `in`, which never throws: the call exists only where this build of MOSS serves downloads.
    const a = ready().api;
    const downloads = "downloads" in a ? (a as { downloads?: { fetch(name: string): Promise<unknown> } }).downloads : undefined;
    if (downloads === undefined) throw new Error("The editor's download isn't available in this build of MOSS yet.");
    await downloads.fetch("editor");
    return true;
  },
  /** A file too large for the page to write in one call, into a folder the person picked (a grant path only). */
  writeFile: async (a: unknown) => {
    const r = rec(a);
    const path = str(r.path, 4096);
    if (!path.startsWith("grant:") || path.split("/").includes("..")) throw new Error("A file is written only inside a folder the person picked.");
    const files = ready().api.files;
    if (files === undefined) throw new Error("The files capability isn't available.");
    await files.write(path, fromBase64(str(r.data, 4_000_000)), { createDirs: true });
  },
  recentList: async () => (await store().recent()),
  recentAdd: async (a: unknown) => (await store().addRecent(str(rec(a).label), str(rec(a).token, 512))),
  autosavePut: async (a: unknown) => {
    const r = rec(a);
    const dir = r.dir === null || r.dir === undefined ? null : str(r.dir, 512);
    return store().saveCopy({ key: str(r.key, 80), name: str(r.name, 256), dir }, filesFromWire(r.files as WireFiles));
  },
  autosaveLatest: async () => (await store().latest()),
  autosaveRead: async (a: unknown) => {
    const r = rec(a);
    return filesToWire(await store().readCopy(str(r.key, 80), Number(r.time)));
  },
  autosaveClear: async (a: unknown) => { await store().clear(str(rec(a).key, 80)); },
};
