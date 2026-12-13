// The Creative plugin's host half (`host.entry`): it holds a channel to each open panel frame, keeps the file waiting for
// an editor that isn't up yet, reads and writes documents for the panels (a page's own calls are capped well under a
// document's size), and serves the `creative` MCP server whose tools a bot uses on the open document.
//
// Exports (the plugin SDK's `HostModule`):
//   start(api) / stop()   accepts the panels' channels
//   ui.hello              what a panel calls before it opens its channel: it starts this half and waits until it accepts
//   ui.open               the Files panel's preview press: reads the file and hands it to its editor's panel
//   mcp.creative            the bot's tools (tools.ts); their instructions are the manifest's (instructions.md)
import { acceptChannels, type Channel, type ChannelAcceptHandle, type HostPluginApi } from "@waifucave/moss-plugin-sdk";
import type { McpServerTransport } from "@waifucave/moss-plugin-sdk";
import { APPS, appById, appForFile, appForMediaType, baseName, extOf } from "../shared/apps";
import { CHANNEL, type ToHost } from "../shared/wire";
import { readWhole, writeDocument, type FileCalls } from "./files";
import { Frames } from "./frames";
import { Photo } from "./photo";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveMcp } from "./mcp";
import { runTool, TOOLS } from "./tools";

let api: HostPluginApi | undefined;
let accepting: ChannelAcceptHandle | undefined;
let frames: Frames | undefined;

const filesOf = (a: HostPluginApi | undefined): FileCalls => {
  const f = a?.files;
  if (f === undefined) throw new Error("the Creative plugin has no access to files");
  return f;
};

/** A panel's own requests over its channel: a write of a document it saved (to the file it came from, or a file the
 *  person picked with Save as…). Made as the plugin, from the person's own Save. */
export function servePanel(channel: Channel, files: () => FileCalls): void {
  channel.on(async (msg, bytes, reply) => {
    const m = msg as ToHost;
    if (m?.op !== "write" || reply === undefined) return;
    if (bytes === undefined) return void reply.fail("no bytes to write");
    const to = m.to.kind === "path" ? m.to.path : m.to.token;
    await writeDocument(files(), to, bytes);
    await reply({ ok: true, bytes: bytes.length });
  });
}

export function start(a: HostPluginApi): void {
  api = a;
  frames = new Frames({ send: (event, data) => a.ui.send(event, data) });
  const held = frames;
  accepting = acceptChannels(a, CHANNEL, (channel, meta) => {
    if (held.add(channel, meta) !== undefined) servePanel(channel, () => filesOf(api));
  });
  accepting.opened.catch(() => undefined);
}

export function stop(): void {
  accepting?.();
  accepting = undefined;
  frames = undefined;
  api = undefined;
  // A picture's copy is let go with the host: none is left in the temp folder.
  photo?.forget();
  photo = undefined;
}

const ready = (): Frames => frames ?? (() => { throw new Error("the Creative plugin isn't started"); })();

export const ui = {
  /** Resolves once this half accepts the panels' channels. */
  async hello(): Promise<{ ok: true }> {
    if (accepting === undefined) throw new Error("the Creative plugin isn't started");
    await accepting.opened;
    return { ok: true };
  },
  /** `{ path, mediaType?, app?, discard? }` from the preview's press: the file goes to its editor's panel (now, or when
   *  it's up). A panel with unsaved work refuses it unless `discard` (the person said yes on the preview's question). */
  async open(args: unknown): Promise<{ delivered: boolean; app: string; unsaved?: string; failed?: string; session?: string }> {
    const a = (args ?? {}) as { path?: unknown; mediaType?: unknown; app?: unknown; discard?: unknown };
    if (typeof a.path !== "string" || a.path === "") throw new Error("open needs a path");
    const app = (typeof a.app === "string" ? appById(a.app) : undefined) ?? (typeof a.mediaType === "string" ? appForMediaType(a.mediaType) : undefined) ?? appForFile(a.path);
    if (app === undefined) throw new Error(`${baseName(a.path)}: no Creative editor opens it`);
    if (!app.opens.includes(extOf(a.path))) throw new Error(`${baseName(a.path)}: ${app.title} doesn't open .${extOf(a.path) || "(no extension)"} files`);
    const bytes = await readWhole(filesOf(api), a.path);
    const r = await ready().open(app, { name: baseName(a.path), path: a.path, bytes }, undefined, a.discard === true);
    if ("refused" in r) return { delivered: false, app: app.id, unsaved: r.refused };
    if ("failed" in r) return { delivered: false, app: app.id, failed: r.failed };
    // Where it went: the session whose tab holds the panel that took it, for the preview to say.
    const session = r.delivered ? r.frame.session : undefined;
    return { delivered: r.delivered, app: app.id, ...(session !== undefined ? { session } : {}) };
  },
};

/** The Photo tools: one per plugin process, so a picture's copy outlives one tool call. */
let photo: Photo | undefined;
const photoOf = (a: HostPluginApi): Photo =>
  (photo ??= new Photo({
    files: filesOf(a),
    downloads: a.downloads,
    confirm: (text) => a.confirm(text),
    // The files any panel holds (and files waiting for one): the program never works on those.
    held: () => (frames === undefined ? [] : [...frames.list().map((f) => f.state?.target), ...APPS.map((x) => frames!.pending(x.id)?.path)].filter((t): t is string => typeof t === "string")),
    tmpRoot: join(tmpdir(), "creative-photo"),
  }));

export const mcp = {
  creative: (transport: McpServerTransport, a: HostPluginApi) =>
    serveMcp(transport, {
      name: "creative",
      version: "1.0.0",
      tools: TOOLS,
      call: (name, args) => runTool({ frames: ready(), files: filesOf(a), downloads: a.downloads, photo: photoOf(a) }, name, args),
    }),
};
