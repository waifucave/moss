// The Media plugin's host half (`host.entry`): it holds a channel to each open panel frame, keeps the file waiting for an editor that
// isn't up yet, reads and writes files for the panels (a page's own calls are capped well under a file's size), reads the media a
// project records from beside it (and only from there: fence.ts), and serves the `media` MCP server whose tools a bot uses on the
// open project.
//
// Exports (the plugin SDK's `HostModule`):
//   start(api) / stop()   accepts the panels' channels
//   ui.hello              what a panel calls before it opens its channel: it starts this half and waits until it accepts
//   ui.open               the Files panel's "Open in Video": reads the file and hands it to its editor's panel
//   mcp.media             the bot's tools (tools.ts); their instructions are the manifest's (instructions.md)
import { acceptChannels, type Channel, type ChannelAcceptHandle, type HostPluginApi } from "@waifucave/moss-plugin-sdk";
import type { McpServerTransport } from "@waifucave/moss-plugin-sdk";
import { appById, appForFile, baseName, extOf, kindOf } from "../shared/apps";
import { beside } from "../shared/fence";
import { CHANNEL, type ToHost, type WriteAnswer } from "../shared/wire";
import { changedSince, readWhole, writeDocument, type FileCalls } from "./files";
import { fileNow, KeptCopies } from "../../office/host/kept-store";
import { isKeptMessage } from "../../office/shared/kept-wire";
import { hashOf } from "../../office/shared/last-saved";
import { renameFile } from "../../creative/shared/rename";
import { Frames } from "./frames";
import { serveMcp } from "./mcp";
import { OWN_WORDS, runTool, TOOLS } from "./tools";

let api: HostPluginApi | undefined;
let accepting: ChannelAcceptHandle | undefined;
let frames: Frames | undefined;
/** The panels' copies of unsaved projects, in the plugin's data folder. */
let kept = new KeptCopies(undefined);

const filesOf = (a: HostPluginApi | undefined): FileCalls => {
  const f = a?.files;
  if (f === undefined) throw new Error("the Media plugin has no access to files");
  return f;
};

/** A panel's own requests over its channel: a write of a project it saved (to the file it came from, or a file the person picked
 *  with Save as…), and the read of a media file a project records. Made as the plugin, from the person's own press or open. */
export function servePanel(channel: Channel, files: () => FileCalls, held: () => Frames | undefined = () => undefined, copies: KeptCopies = kept): void {
  const now = fileNow(files);
  channel.on(async (msg, bytes, reply) => {
    const m = msg as ToHost;
    if (reply === undefined) return;
    if (isKeptMessage(msg)) return void (await copies.serve(channel, msg, bytes, reply, now));
    if (m?.op === "rename" && typeof m.from === "string" && typeof m.to === "string") {
      try {
        await renameFile(files(), m.from, m.to);
      } catch (e) {
        return void (await reply.fail(e instanceof Error ? e.message : String(e)));
      }
      return void (await reply({ ok: true }));
    }
    if (m?.op === "write") {
      if (bytes === undefined) return void reply.fail("no bytes to write");
      const to = m.to.kind === "path" ? m.to.path : m.to.token;
      const changed = m.replace === true ? undefined : await changedSince(files(), to, m.was);
      if (changed !== undefined) return void (await reply({ ok: false, changed } satisfies WriteAnswer));
      await writeDocument(files(), to, bytes, undefined, m.replace ? undefined : m.was);
      await copies.saved(channel, m.kept);
      await reply({ ok: true, bytes: bytes.length, was: hashOf(bytes) } satisfies WriteAnswer);
      return;
    }
    if (m?.op === "media" && typeof m.project === "string" && typeof m.recorded === "string") {
      // The fence: a recorded name is read only when it names a file in the project's own folder or below it. The read is the
      // plugin's normal file reading, so the person's read rules and the existing fences still apply to it.
      const log = held()?.mediaLog(m.project);
      let at: string;
      try {
        at = beside(m.project, m.recorded);
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        log?.refused.push({ recorded: m.recorded.slice(0, 200), why });
        return void reply.fail(why);
      }
      try {
        const file = await readWhole(files(), at);
        log?.read.push(at);
        await reply({ ok: true, path: at }, file);
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        log?.refused.push({ recorded: m.recorded.slice(0, 200), why });
        reply.fail(why);
      }
    }
  });
}

export function start(a: HostPluginApi): void {
  api = a;
  kept = new KeptCopies(a.storage?.dataFolder);
  kept.tend();
  frames = new Frames({ send: (event, data) => a.ui.send(event, data) });
  const held = frames;
  accepting = acceptChannels(a, CHANNEL, (channel, meta) => {
    if (held.add(channel, meta) !== undefined) servePanel(channel, () => filesOf(api), () => frames);
  });
  accepting.opened.catch(() => undefined);
}

export function stop(): void {
  kept.end();
  accepting?.();
  accepting = undefined;
  frames = undefined;
  api = undefined;
}

const ready = (): Frames => frames ?? (() => { throw new Error("the Media plugin isn't started"); })();

export const ui = {
  /** Resolves once this half accepts the panels' channels. */
  async hello(): Promise<{ ok: true }> {
    if (accepting === undefined) throw new Error("the Media plugin isn't started");
    await accepting.opened;
    return { ok: true };
  },
  /** `{ path, app?, discard? }` from the Files panel's "Open in Video": the file goes to its editor's panel (now, or when it's up): a
   *  project opens, a media file is imported into the open project. A panel with unsaved work refuses a project unless `discard`. */
  async open(args: unknown): Promise<{ delivered: boolean; app: string; kind: string; unsaved?: string; failed?: string; session?: string; note?: string }> {
    const a = (args ?? {}) as { path?: unknown; app?: unknown; documentId?: unknown; discard?: unknown };
    if (typeof a.path !== "string" || a.path === "") throw new Error("open needs a path");
    const app = (typeof a.app === "string" ? appById(a.app) : undefined) ?? appForFile(a.path);
    if (app === undefined) throw new Error(`${baseName(a.path)}: no Media editor opens it`);
    const kind = kindOf(app, a.path);
    if (kind === undefined) throw new Error(`${baseName(a.path)}: ${app.title} doesn't open .${extOf(a.path) || "(no extension)"} files`);
    const bytes = await readWhole(filesOf(api), a.path);
    const r = await ready().open(app, { name: baseName(a.path), path: a.path, bytes, ...(kind === "media" ? { import: true as const } : {}) }, undefined, a.discard === true, typeof a.documentId === "string" ? a.documentId : undefined);
    if ("refused" in r) return { delivered: false, app: app.id, kind, unsaved: r.refused };
    if ("failed" in r) return { delivered: false, app: app.id, kind, failed: r.failed };
    // Where it went: the session whose tab holds the panel that took it, for the button to say.
    const session = r.delivered ? r.frame.session : undefined;
    return { delivered: r.delivered, app: app.id, kind, ...(session !== undefined ? { session } : {}), ...(r.delivered && r.note !== undefined ? { note: r.note } : {}) };
  },
};

export const mcp = {
  media: (transport: McpServerTransport, a: HostPluginApi) =>
    serveMcp(transport, {
      name: "media",
      version: "1.0.0",
      tools: TOOLS,
      own: OWN_WORDS,
      call: (name, args) => runTool({ frames: ready(), files: filesOf(a), downloads: a.downloads, ...(a.tools !== undefined ? { caller: async () => (await a.tools!.currentCaller()).sessionId } : {}) }, name, args),
    }),
};
