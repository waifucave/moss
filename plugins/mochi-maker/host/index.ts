// The host half of Mochi Maker (its `host.entry`): the `editor` MCP server, whose tools reach the panel open for the call's
// session, and what the panel calls (`ui`): its registration, its answers, the recent projects and the auto-saved copies.
//
// Exports (the plugin SDK's `HostModule` and handlers):
//   start(api) / stop()    the data folder and the relay to the panels
//   mcp.editor             the `mochi_*` tools (tools.ts)
//   ui                     what the panel calls: register, unregister, ack, decline, reply, editorEntry, recent*, autosave*
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { acceptChannels, writeLarge } from "@waifucave/moss-plugin-sdk";
import { ProjectChannel, type PickedFiles } from "./project-channel";
import { serveChannel, type ChannelHandlerLike } from "./channel";
import { editorFolder } from "./editor-folder";
import { serveMcp, type McpServerTransport } from "./mcp";
import { PanelRelay } from "./relay";
import { PluginData } from "./store";
import { OWN_WORDS, runTool, TOOLS } from "./tools";
import { entryFiles } from "../shared/entry-files";
import { fromBase64, PIECE, toBase64 } from "../shared/blobs";
import { CHANNEL_NAME, NO_BUILD, type PanelReply } from "../shared/protocol";

/** The parts of the plugin API this half uses. */
export interface MochiHostApi {
  readonly ui: { send(event: string, data?: unknown): void };
  readonly storage: { readonly dataFolder?: string };
  /** The streams the plugin channel stands on; absent in a test that has no channel. */
  readonly streams?: Parameters<typeof acceptChannels>[0]["streams"];
  /** The `files` capability: a file in a folder the person picked (a grant), which a page can't write whole past 1 MB. */
  readonly files?: PickedFiles;
}

/** Where the panel's page serves the editor's files from: the plugin's own folder. */
export const EDITOR_BASE = "/_p/mochi-maker/editors/editor-web/";

const INSTRUCTIONS = [
  "These tools drive the Mochi Maker editor open in the Mochi Maker panel of this MOSS Code session.",
  "The person sees every change land and can undo it. While they edit, a change fails with control_held: wait and run it again.",
  "Start with mochi_status and mochi_describe, read with mochi_query, change with mochi_run, look with mochi_render.",
].join(" ");

let api: MochiHostApi | undefined;
let data: PluginData | undefined;
let relay: PanelRelay | undefined;
/** The API the MCP server was given: the host runs each tool call inside its call, so `ui.send` through it carries the call's session. */
const saves = new Set<ProjectChannel>();
let stopChannels: (() => void) | undefined;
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
  // Each panel opens a channel by this name; its requests are answered by the handlers below.
  stopChannels = a.streams === undefined ? undefined : acceptChannels({ streams: a.streams }, CHANNEL_NAME, servePanel) as () => void;
}

export async function stop(): Promise<void> {
  const closing = [...saves].map((c) => c.close());
  saves.clear();
  stopChannels?.();
  stopChannels = undefined;
  api = undefined;
  data = undefined;
  relay = undefined;
  callApi = undefined;
  await Promise.all(closing);
}

export const mcp = {
  async editor(transport: McpServerTransport, a?: MochiHostApi): Promise<void> {
    if (a !== undefined) callApi = a;
    await serveMcp(transport, { name: "mochi", version: "1.0.0", instructions: INSTRUCTIONS, tools: TOOLS, own: OWN_WORDS, call: (name, args) => runTool(name, args, ready().relay) });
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
  ack: (a: unknown) => ready().relay.ack(str(rec(a).id), str(rec(a).peer)),
  decline: (a: unknown) => { ready().relay.decline(str(rec(a).id), str(rec(a).peer)); },
  reply: (a: unknown) => { ready().relay.reply(str(rec(a).id), rec(a).reply as PanelReply); },
  /** The editor's web build comes with MOSS (`editors/editor-web/`, staged by the release): its `index.html` is read as text from the
   *  plugin's own folder, and the panel is told where the files are served (`/_p/mochi-maker/…`) and which to load. */
  editorEntry: async () => {
    let page: string;
    try {
      page = readFileSync(join(editorFolder(), "index.html"), "utf8");
    } catch {
      throw new Error(`${NO_BUILD}: it comes with MOSS, and the release stages it.`);
    }
    return { base: EDITOR_BASE, ...entryFiles(page) };
  },
  /** A file too large for the page to write in one call, into a folder the person picked (a grant path only). */
  writeFile: async (a: unknown, bytes?: Uint8Array) => {
    const r = rec(a);
    const path = str(r.path, 4096);
    if (!path.startsWith("grant:") || path.split("/").includes("..")) throw new Error("A file is written only inside a folder the person picked.");
    const files = ready().api.files;
    if (files === undefined) throw new Error("The files capability isn't available.");
    const data = bytes ?? (typeof r.data === "string" ? fromBase64(r.data) : undefined);
    if (data === undefined) throw new Error("writeFile takes the file's bytes.");
    // One call to the engine carries about 17 MB, and a project's pictures may be far larger: it goes in pieces.
    await writeLarge(files, path, data, { createDirs: true, pieceSize: PIECE });
  },
  recentList: async () => (await store().recent()),
  recentAdd: async (a: unknown) => (await store().addRecent(str(rec(a).label), str(rec(a).token, 512))),
  // A copy travels file by file and in pieces: one message carries no more than 128 MB, and a project may be larger.
  autosaveBegin: async (a: unknown) => (await store().beginCopy(str(rec(a).key, 80))),
  autosavePart: async (a: unknown, bytes?: Uint8Array) => {
    const r = rec(a);
    await store().putPart(str(r.key, 80), Number(r.time), str(r.path, 1024), Number(r.at), bytes ?? new Uint8Array());
  },
  autosaveEnd: async (a: unknown) => {
    const r = rec(a);
    const dir = r.dir === null || r.dir === undefined ? null : str(r.dir, 512);
    const token = typeof r.token === "string" && r.token !== "" ? str(r.token, 512) : undefined;
    const files = (Array.isArray(r.files) ? r.files : []).map((f: unknown) => [str((f as unknown[])[0], 1024), Number((f as unknown[])[1])] as const);
    return store().endCopy({ ...(typeof r.baseline === "string" ? { baseline: str(r.baseline, 64) } : {}), key: str(r.key, 80), name: str(r.name, 256), dir, ...(token !== undefined ? { token } : {}), time: Number(r.time) }, files);
  },
  autosaveDrop: async (a: unknown) => { await store().dropCopy(str(rec(a).key, 80), Number(rec(a).time)); },
  autosaveLatest: async () => (await store().latest()),
  autosaveFiles: async (a: unknown) => (await store().copyFiles(str(rec(a).key, 80), Number(rec(a).time))),
  autosaveRead: async (a: unknown) => {
    const r = rec(a);
    return toBase64(await store().readPart(str(r.key, 80), Number(r.time), str(r.path, 1024), Number(r.at), Math.min(Number(r.length), PIECE)));
  },
  autosaveClear: async (a: unknown) => { await store().clear(str(rec(a).key, 80)); },
};

// A save belongs to the channel that started it. Closing it queues release
// behind any member still being written, even when the page cannot reply.
export function servePanel(channel: ChannelHandlerLike): void {
  const files = ready().api.files;
  const handlers: Record<string, (a: unknown, bytes?: Uint8Array) => unknown> = { ...ui };
  if (files) {
    const project = new ProjectChannel(files);
    saves.add(project);
    channel.onClose?.(() => { saves.delete(project); void project.close().catch(() => {}); });
    handlers.projectStamp = (a) => project.stamp(rec(a).token, rec(a).writing === true);
    handlers.beginSave = (a) => project.begin(rec(a).token);
    handlers.endSave = (a) => project.end(rec(a).token);
    const expected = (a: unknown) => rec(a).expectedHash === null ? null : str(rec(a).expectedHash, 64);
    const published = async (result: Promise<unknown>) => {
      try { await result; return { ok: true }; }
      catch (e) {
        // A file the system, its owner or another program keeps from being written has its own words for the person.
        const reason = (e as { detail?: { reason?: unknown } })?.detail?.reason;
        return { ok: false, code: (e as { code?: string })?.code ?? "failed", ...(reason === "read-only" || reason === "unwritable" || reason === "in-use" ? { words: (e as Error).message } : {}) };
      }
    };
    handlers.projectPart = (a, bytes) => published(project.part(str(rec(a).path, 4096), Number(rec(a).offset), rec(a).last === true, expected(a), bytes));
    handlers.preserveJournal = (a) => published(project.preserve(str(rec(a).path, 4096), str(rec(a).journalHash, 64)));
    handlers.removeProjectFile = (a) => published(project.remove(str(rec(a).path, 4096), str(rec(a).journalHash, 64)));
    handlers.writeFile = (a, bytes) => rec(a).project === true
      ? published(project.whole(str(rec(a).path, 4096), expected(a), bytes)) : ui.writeFile(a, bytes);
  }
  serveChannel(handlers)(channel);
}
