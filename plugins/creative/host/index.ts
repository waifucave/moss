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
import { CHANNEL, type ToHost, type WireTarget, type WriteAnswer } from "../shared/wire";
import { fileNow, KeptCopies } from "../../office/host/kept-store";
import { isKeptMessage } from "../../office/shared/kept-wire";
import { hashOf, IN_A_PANEL } from "../../office/shared/last-saved";
import { changedSince, lastSaved, readForPanel, readWhole, writeDocument, type FileCalls } from "./files";
import { renameFile } from "../shared/rename";
import { Frames, sessionOf } from "./frames";
import { Photo, type Held } from "./photo";
import { PageReader, programIn } from "./read";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveMcp } from "./mcp";
import { BackupStore, readyLibrary, serveLibrary } from "./library";
import { isAddable, LIBRARY } from "../shared/library";
import { runTool, TOOLS } from "./tools";

let api: HostPluginApi | undefined;
let accepting: ChannelAcceptHandle | undefined;
let frames: Frames | undefined;
/** The Photo library's backup in the plugin's data folder, and photos waiting for its panel. */
let store = new BackupStore(undefined);
/** The panels' copies of unsaved work, there too. */
let copies = new KeptCopies(undefined);
/** The folder of the plugin's own that macOS keeps its prepared reader in (read.ts). */
let own: string | undefined;
const waiting: { name: string; path: string; bytes: Uint8Array }[] = [];

const filesOf = (a: HostPluginApi | undefined): FileCalls => {
  const f = a?.files;
  if (f === undefined) throw new Error("the Creative plugin has no access to files");
  return f;
};

/** A panel's own requests over its channel: a write of a document it saved (to the file it came from, or a file the
 *  person picked with Save as…). Made as the plugin, from the person's own Save. */
export function servePanel(channel: Channel, files: () => FileCalls, library: () => BackupStore = () => store, reader = new PageReader(programIn(own)), kept: KeptCopies = copies): void {
  const now = fileNow(files);
  // Only the PDF panel has pages to read, and only what it shows; its closing ends what is being read for it.
  const reads = channel.meta?.app === "pdfcraft";
  if (reads) channel.onClose(() => reader.close());
  channel.on(async (msg, bytes, reply) => {
    const m = msg as ToHost;
    if (m?.op === "read-stop") return void (reads && reader.stop(m.id));
    if (reply === undefined) return;
    if (isKeptMessage(msg)) return void (await kept.serve(channel, msg, bytes, reply, now));
    if (typeof m?.op === "string" && (m.op.startsWith("backup-") || m.op.startsWith("made-") || m.op === "notice")) {
      try {
        if (m.op === "made-waiting" || m.op === "made-lost") {
          const at = library(), id = m.id;
          if (at.here(id, channel)) channel.onClose(() => at.left(id, channel));
        }
        const r = await serveLibrary(library(), m as never, bytes);
        if (r !== undefined) await reply(r.msg, r.bytes);
      } catch (e) {
        await (reply.fail?.(e instanceof Error ? e.message : String(e)) ?? reply({ error: String(e) }));
      }
      return;
    }
    if (reads && m?.op === "read-about") {
      try {
        await reply({ reads: (await reader.about()) ?? null });
      } catch (e) {
        await reply.fail(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    if (reads && m?.op === "read-page") {
      try {
        await reply({ lines: await reader.page(m.id, bytes, m.language) });
      } catch (e) {
        await reply.fail(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    if (m?.op === "rename" && typeof m.from === "string" && typeof m.to === "string") {
      try {
        await renameFile(files(), m.from, m.to);
      } catch (e) {
        return void (await reply.fail(e instanceof Error ? e.message : String(e)));
      }
      return void (await reply({ ok: true }));
    }
    if (m?.op === "there" && typeof m.path === "string") {
      try {
        return void (await reply({ there: (await files().stat(m.path)) !== null }));
      } catch (e) {
        return void (await reply.fail(e instanceof Error ? e.message : String(e)));
      }
    }
    if (m?.op === "since") {
      const changed = await changedSince(files(), placeOf(m.to), m.was);
      return void (await reply(changed !== undefined ? { changed } : {}));
    }
    if (m?.op === "wrote") {
      lastSaved.savedAs(placeOf(m.to), m.was, IN_A_PANEL);
      await kept.saved(channel, m.kept);
      return void (await reply({ ok: true }));
    }
    if (m?.op !== "write") return;
    if (bytes === undefined) return void reply.fail("no bytes to write");
    const to = placeOf(m.to);
    if (m.fresh === true && (await files().stat(to)) !== null) return void reply.fail(`${baseName(to)} is already there`);
    const changed = m.replace === true ? undefined : await changedSince(files(), to, m.was);
    if (changed !== undefined) return void (await reply({ ok: false, changed } satisfies WriteAnswer));
    await writeDocument(files(), to, bytes, undefined, m.replace ? undefined : m.was);
    await kept.saved(channel, m.kept);
    await reply({ ok: true, bytes: bytes.length, was: hashOf(bytes) } satisfies WriteAnswer);
  });
}

const placeOf = (to: WireTarget): string => (to.kind === "path" ? to.path : to.token);

export function start(a: HostPluginApi): void {
  api = a;
  own = a.storage?.dataFolder;
  store = new BackupStore(own);
  copies = new KeptCopies(own);
  copies.tend();
  frames = new Frames({ send: (event, data) => a.ui.send(event, data), onReady: (f) => void drainWaiting(f) });
  const held = frames;
  accepting = acceptChannels(a, CHANNEL, (channel, meta) => {
    if (held.add(channel, meta) !== undefined) servePanel(channel, () => filesOf(api));
  });
  accepting.opened.catch(() => undefined);
}

/** Photos pressed in Files before the panel's editor was up: handed over once a frame of it is ready and showing. */
async function drainWaiting(frame: { app: string; state?: { hidden?: boolean }; channel: Channel }): Promise<void> {
  if (frame.app !== LIBRARY.id || frame.state?.hidden === true) return;
  while (waiting.length > 0) {
    const w = waiting.shift()!;
    try {
      await frame.channel.request({ op: "lib-add", name: w.name }, w.bytes, { timeoutMs: 60_000 });
    } catch {
      // The photo is the person's file, unchanged; it can be pressed again.
    }
  }
}

export function stop(): void {
  copies.end();
  accepting?.();
  accepting = undefined;
  frames = undefined;
  api = undefined;
  // The pictures' copies are let go with the host: none is left in the temp folder.
  photo?.forgetAll();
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
  /** The Files panel's "Open in Photo library": the photo is read and added to the library now, or when its panel's editor is up. */
  async addPhoto(args: unknown): Promise<{ delivered: boolean }> {
    const a = (args ?? {}) as { path?: unknown };
    if (typeof a.path !== "string" || a.path === "") throw new Error("addPhoto needs a path");
    if (!isAddable(a.path).ok) throw new Error(`${baseName(a.path)}: Photo library takes .jpg, .png, .webp, .tif and RAW photos`);
    const bytes = await readWhole(filesOf(api), a.path);
    try {
      const frame = await readyLibrary({ frames: ready() });
      await frame.channel.request({ op: "lib-add", name: baseName(a.path) }, bytes, { timeoutMs: 120_000 });
      return { delivered: true };
    } catch {
      waiting.push({ name: baseName(a.path), path: a.path, bytes });
      if (waiting.length > 20) waiting.shift();
      return { delivered: false };
    }
  },
  /** `{ path, mediaType?, app?, discard? }` from the preview's press: the file goes to its editor's panel (now, or when
   *  it's up). A panel with unsaved work refuses it unless `discard` (the person said yes on the preview's question). */
  async open(args: unknown): Promise<{ delivered: boolean; app: string; unsaved?: string; failed?: string; session?: string }> {
    const a = (args ?? {}) as { path?: unknown; mediaType?: unknown; app?: unknown; documentId?: unknown; discard?: unknown };
    if (typeof a.path !== "string" || a.path === "") throw new Error("open needs a path");
    const app = (typeof a.app === "string" ? appById(a.app) : undefined) ?? (typeof a.mediaType === "string" ? appForMediaType(a.mediaType) : undefined) ?? appForFile(a.path);
    if (app === undefined) throw new Error(`${baseName(a.path)}: no Creative editor opens it`);
    if (!app.opens.includes(extOf(a.path))) throw new Error(`${baseName(a.path)}: ${app.title} doesn't open .${extOf(a.path) || "(no extension)"} files`);
    const file = await readForPanel(filesOf(api), a.path, app);
    const r = await ready().open(app, { name: baseName(a.path), path: a.path, ...file }, undefined, a.discard === true, typeof a.documentId === "string" ? a.documentId : undefined);
    if ("refused" in r) return { delivered: false, app: app.id, unsaved: r.refused };
    if ("failed" in r) return { delivered: false, app: app.id, failed: r.failed };
    // Where it went: the session whose tab holds the panel that took it, for the preview to say.
    const session = r.delivered ? r.frame.session : undefined;
    return { delivered: r.delivered, app: app.id, ...(session !== undefined ? { session } : {}) };
  },
};

/** Each file a panel has open, waits for or keeps as the picture that was opened, and where. */
export function heldBy(held: Frames): Held[] {
  const titleOf = (id: string) => appById(id)?.title ?? id;
  const out: Held[] = [];
  for (const f of held.list()) {
    const where = `the ${titleOf(f.app)} panel${sessionOf(f) !== undefined ? ` of session ${sessionOf(f)}` : ""}`;
    if (f.state?.target !== undefined) out.push({ path: f.state.target, where, ...(f.state.picked !== undefined ? { picked: f.state.picked } : {}) });
    if (f.state?.kept !== undefined && f.state.kept !== f.state.target) out.push({ path: f.state.kept, where, kept: true });
  }
  for (const x of APPS) {
    const path = held.pending(x.id)?.path;
    if (path !== undefined) out.push({ path, where: `the ${x.title} panel, which hasn't taken it yet` });
  }
  return out;
}

/** The Photo tools: one per plugin process, so a session's copies outlive one tool call. */
let photo: Photo | undefined;
const photoOf = (a: HostPluginApi): Photo =>
  (photo ??= new Photo({
    files: filesOf(a),
    program: (folder, name) => a.downloads.program(folder, name),
    // The files any panel holds (and files waiting for one): the program never works on those.
    held: () => (frames === undefined ? [] : heldBy(frames)),
    tmpRoot: join(tmpdir(), "creative-photo"),
  }));

export const mcp = {
  creative: (transport: McpServerTransport, a: HostPluginApi) =>
    serveMcp(transport, {
      name: "creative",
      version: "1.0.0",
      tools: TOOLS,
      call: (name, args) => runTool({ frames: ready(), files: filesOf(a), downloads: a.downloads, photo: photoOf(a), library: { store, confirm: (text) => a.confirm(text) }, ...(a.tools !== undefined ? { caller: async () => (await a.tools!.currentCaller()).sessionId } : {}) }, name, args),
    }),
};
