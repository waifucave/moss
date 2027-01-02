// Fakes for the plugin API's pieces: a files API over an in-memory tree of grants, a host/panel hub, a `window.mochi`, a scaler.
import { readFileSync, statSync, mkdtempSync, mkdirSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { FolderSaves } from "../../../packages/core/src/fence/folder-saves";
import type { FileStat, FolderSaveOperation } from "@waifucave/moss-plugin-sdk";
import { fakePiecedWrites } from "@waifucave/moss-plugin-sdk/ui/testing";
import { answerRequests } from "../client/answer";
import { channelAdapter, type CallOf, type ChannelLike, type PanelChannel } from "../client/channel";
import type { FilesLike } from "../client/editor-files";
import type { Scaler } from "../client/images";
import { runPanelTool, type MochiLike, type RunDeps } from "../client/run-tool";
import * as host from "../host/index";
import { setEditorFolder } from "../host/editor-folder";
import { toBase64 } from "../shared/blobs";
import { REQUEST_EVENT, type PanelRequest } from "../shared/protocol";

export const tmp = (): string => mkdtempSync(join(tmpdir(), "mochi-maker-test-"));

// ---- files ----------------------------------------------------------------------------------------------------------

export interface FakeFiles extends FilesLike {
  diskPath(ref: string): string;
  readonly writable: Set<string>;
  tree: Map<string, Uint8Array>;
  writes: string[];
  removes: string[];
  readCalls: { path: string; offset?: number; length?: number }[];
  /** The bytes of each piece of a pieced write, in order. */
  pieces: number[];
  picks: { folder: { token: string; name: string }[]; open: { token: string; name: string }[] };
  pickedFolderWriting: boolean[];
}

/** An in-memory tree keyed by full path (`grant:g1/meshes/a.json`). The next folder pick hands out `picks.folder.shift()`. */
export function fakeFiles(): FakeFiles {
  const writable = new Set<string>();
  const root = tmp();
  const diskPath = (ref: string) => join(root, ...ref.slice("grant:".length).split("/"));
  // The host and the page see the same files. In particular removing a member
  // has to succeed on disk before the fake can forget it.
  const tree = new class extends Map<string, Uint8Array> {
    override set(name: string, value: Uint8Array) {
      const file = diskPath(name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, value);
      return super.set(name, value);
    }
    override delete(name: string) { rmSync(diskPath(name), { force: true }); return super.delete(name); }
    override clear() { for (const key of this.keys()) this.delete(key); }
  }();
  const f: FakeFiles = {
    tree, diskPath, writable, writes: [], removes: [], readCalls: [], pieces: [], pickedFolderWriting: [],
    picks: { folder: [], open: [] },
    async pickFolder(opts) {
      f.pickedFolderWriting.push(opts?.forWriting === true);
      const next = f.picks.folder.shift();
      if (next === undefined) return { cancelled: true };
      if (opts?.forWriting) writable.add(next.token);
      return { grants: [{ token: next.token, name: next.name, kind: "folder", access: opts?.forWriting ? "readwrite" : "read" }] };
    },
    async pickOpen() {
      const next = f.picks.open.shift();
      if (next === undefined) return { cancelled: true };
      return { grants: [{ token: next.token, name: next.name, kind: "file", access: "read" }] };
    },
    async list(path) {
      const out = new Map<string, FileStat>();
      const prefix = `${path}/`;
      for (const [p, b] of tree) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        const slash = rest.indexOf("/");
        const name = slash === -1 ? rest : rest.slice(0, slash);
        if (slash === -1) out.set(name, { path: `${prefix}${name}`, type: "file", size: b.length, modifiedAt: 1000, executable: false });
        else out.set(name, { path: `${prefix}${name}`, type: "dir", size: 0, modifiedAt: 1000, executable: false });
      }
      return [...out.values()];
    },
    async stat(path) {
      const b = tree.get(path);
      return b === undefined ? null : { path, type: "file", size: b.length, modifiedAt: 4242, executable: false };
    },
    async readBytes(path, opts) {
      f.readCalls.push({ path, ...(opts?.offset !== undefined ? { offset: opts.offset } : {}), ...(opts?.length !== undefined ? { length: opts.length } : {}) });
      const b = tree.get(path);
      if (b === undefined) throw new Error(`no such file: ${path}`);
      return opts?.length === undefined ? b : b.subarray(opts.offset ?? 0, (opts.offset ?? 0) + opts.length);
    },
    async readText(path) {
      const b = tree.get(path);
      if (b === undefined) throw new Error(`no such file: ${path}`);
      return new TextDecoder().decode(b);
    },
    async write(path, data) {
      f.writes.push(path);
      tree.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
    },
    async remove(path) {
      if (path.startsWith("grant:")) throw new Error("this call doesn’t take a picked file");
      f.removes.push(path);
      tree.delete(path);
    },
    async watch() {
      return () => {};
    },
  };
  return f;
}

export const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
export const text = (b: Uint8Array | undefined): string => (b === undefined ? "" : new TextDecoder().decode(b));
export const assetName = (c: string): string => `assets/sha256-${c.repeat(64)}.png`;

// ---- pictures --------------------------------------------------------------------------------------------------------

/** A PNG's first bytes with its IHDR (a real signature and size), padded to `padding` more bytes: what the host half reads. */
export function pngBytes(width: number, height: number, padding = 0): Uint8Array {
  const b = new Uint8Array(33 + padding);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width);
  new DataView(b.buffer).setUint32(20, height);
  return b;
}
export const pngUrl = (w: number, h: number, padding = 0): string => `data:image/png;base64,${toBase64(pngBytes(w, h, padding))}`;

/** A JPEG's first bytes: SOI, then a start-of-frame with the size. */
export function jpegUrl(w: number, h: number, padding = 0): string {
  const b = new Uint8Array(20 + padding);
  b.set([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3]);
  return `data:image/jpeg;base64,${toBase64(b)}`;
}

export interface FakeScaler extends Scaler { encodes: { w: number; h: number; type: string }[]; source: { width: number; height: number }; pngPadding: number }
/** The screenshot is `source` big; each encode makes a picture of the size asked for, a PNG as large as `pngPadding` says. */
export function fakeScaler(source = { width: 2048, height: 1536 }): FakeScaler {
  const s: FakeScaler = {
    encodes: [], source, pngPadding: 0,
    async size() { return s.source; },
    async encode(_url, w, h, type) {
      s.encodes.push({ w, h, type });
      return type === "image/png" ? pngUrl(w, h, s.pngPadding) : jpegUrl(w, h, 100);
    },
    async sheet(urls, columns, maxSide) {
      const rows = Math.ceil(urls.length / columns);
      return pngUrl(Math.min(maxSide, 400 * columns), Math.min(maxSide, 300 * rows));
    },
  };
  return s;
}

// ---- window.mochi ----------------------------------------------------------------------------------------------------

export interface FakeMochi extends MochiLike {
  calls: { method: string; args: unknown[] }[];
  poseNow: Record<string, number>;
  runError: unknown;
  shot: string;
}

export function fakeMochi(): FakeMochi {
  const m: FakeMochi = {
    calls: [], poseNow: { ParamAngleX: 0 }, runError: undefined, shot: pngUrl(2048, 1536),
    async run(label, items, options) {
      m.calls.push({ method: "run", args: [label, items, options] });
      if (m.runError !== undefined) throw m.runError;
      return { revision: 7, itemResults: items.map(() => ({})) };
    },
    undo(n) { m.calls.push({ method: "undo", args: [n] }); return { revision: 5 }; },
    redo(n) { m.calls.push({ method: "redo", args: [n] }); return { revision: 6 }; },
    history() { return [{ revision: 1 }, { revision: 2 }]; },
    describe(w) { m.calls.push({ method: "describe", args: [w] }); return [{ name: "param.create" }]; },
    schema(k) { return { kind: k }; },
    errorCodes() { return ["E_NOT_FOUND"]; },
    query(q) { m.calls.push({ method: "query", args: [q] }); return { items: [] }; },
    get(ref) { return { ref }; },
    validate() { return { problems: [] }; },
    diff(from, to) { return { from, to }; },
    async export() { return { report: { mocVersion: 4 }, files: ["a.moc3"] }; },
    async exportMovie(settings) { m.calls.push({ method: "exportMovie", args: [settings] }); return { frames: 2, files: new Map([["frame-0001.png", bytes("one")], ["frame-0002.png", bytes("two")]]) }; },
    pose() { return { ...m.poseNow }; },
    setPose(v) { m.calls.push({ method: "setPose", args: [v] }); Object.assign(m.poseNow, v); return { ...m.poseNow }; },
    selection() { return { uid: null, vertices: [] }; },
    evaluate() { return { drawables: [] }; },
    async settled() { return { revision: 7 }; },
    async screenshot() { return m.shot; },
    errorJson(e) { return { error: { category: "failed", message: e instanceof Error ? e.message : String(e) } }; },
  };
  return m;
}

// ---- the host half and its panels ------------------------------------------------------------------------------------

/** What a tool call's `ui.send` becomes: each panel hears it with the session of the call the core bound. */
export interface Hub {
  /** The session the next tool call is for (the core's record of the call). */
  files?: FakeFiles;
  callSession: string;
  panels: { peer: string; session: string; channel: PanelChannel; stop(): void }[];
  sent: { event: string; data: unknown }[];
  dataFolder: string;
}

/** Starts the real host half on a fake API and returns a hub to open fake panels on. */
export function startHost(o?: FakeFiles | { editorFolder: string }, files2?: FakeFiles, older: boolean | "unsupported" | "readOnly" | "noInspect" = false): Hub {
  const files = o !== undefined && "tree" in o ? o : files2;
  const editorFolder = o !== undefined && "editorFolder" in o ? o.editorFolder : undefined;
  const hub: Hub = { ...(files ? { files } : {}), callSession: "s1", panels: [], sent: [], dataFolder: tmp() };
  const listeners = new Set<(data: unknown, call?: CallOf) => void>();
  (hub as Hub & { listeners: typeof listeners }).listeners = listeners;
  host.stop();
  setEditorFolder(editorFolder);
  const pieced = fakePiecedWrites(files?.tree);
  const saves = new FolderSaves({
    resolve(_plugin, ref, access) {
      const token = ref.split("/")[0]!;
      if (!files || (access === "write" && !files.writable.has(token))) throw new Error("picked to open, not to save");
      const root = access === "read" ? dirname(files.diskPath(token + "/member")) : files.diskPath(token);
      mkdirSync(root, { recursive: true });
      return { path: ref === token ? root : files.diskPath(ref), grant: { path: root, kind: "folder" } };
    },
  });
  host.start({
    ui: { send(event, data) { hub.sent.push({ event, data }); if (event === REQUEST_EVENT) for (const l of [...listeners]) l(data, { session: hub.callSession }); } },
    storage: { dataFolder: hub.dataFolder },
    ...(files === undefined ? {} : { files: { ...pieced, list: files.list,
      async stat(ref: string) {
        if (!ref.endsWith("/.mochi-save.lock")) return files.stat(ref);
        const path = files.diskPath(ref);
        if (!existsSync(path)) return null;
        return { path: ref, type: "file" as const, size: statSync(path).size, modifiedAt: 0, executable: false };
      },
      async readBytes(ref: string, opts?: { offset?: number; length?: number }) {
        return ref.endsWith("/.mochi-save.lock") ? readFileSync(files.diskPath(ref)) : files.readBytes(ref, opts);
      },
      async writeBegin(path: string, options?: { expectedHash?: string | null }) {
        if (!files.writable.has(path.split("/")[0]!)) throw new Error("that file was picked to open, not to save");
        if (options?.expectedHash !== undefined) {
          const data = files.tree.get(path);
          const hash = data ? new Bun.CryptoHasher("sha256").update(data).digest("hex") : null;
          if (hash !== options.expectedHash) throw Object.assign(new Error("replaced"), { code: "conflict" });
        }
        return pieced.writeBegin(path);
      },
      async writePiece(handle: string, data: Uint8Array, offset: number) {
        files.pieces.push(data.length);
        return pieced.writePiece(handle, data, offset);
      },
      ...(older === true ? {} : { folderSave: async (token: string, op: FolderSaveOperation) => {
        if (older === "unsupported") throw Object.assign(new Error("old"), { code: "unsupported" });
        if ((older === "readOnly" && op.action === "begin") || (older === "noInspect" && op.action === "inspect"))
          throw Object.assign(new Error("old"), { code: "refused" });
        return saves.run("editor", token, op);
      } }),
    } }),
  });
  return hub;
}

/** The panel's channel to the real host half's `ui` table, over the plugin channel's shape (`serveChannel` answers each request
 *  by name, with the bytes beside it). `limit` is the message size the panel's end allows (a test of the picture fallback). */
export function channelFor(hub: Hub, limit = Infinity): { close(): void; channel: PanelChannel; requests: { method: string; size: number; path?: string }[] } {
  const listeners = (hub as Hub & { listeners: Set<(data: unknown, call?: CallOf) => void> }).listeners;
  const requests: { method: string; size: number; path?: string }[] = [];
  let handler: ((msg: unknown, bytes: Uint8Array | undefined, reply: never) => void | Promise<void>) | undefined;
  let close: () => void = () => {};
  host.servePanel({ onClose: (cb) => { close = () => cb("closed"); return () => {}; }, on: (h) => { handler = h as typeof handler; return () => {}; } });
  const like: ChannelLike = {
    request: (msg, bytes) => new Promise((resolve, reject) => {
      const m = msg as { method: string; args?: unknown };
      const path = (m.args as { path?: string } | undefined)?.path;
      requests.push({ method: m.method, size: JSON.stringify(m.args ?? null).length + (bytes?.length ?? 0), ...(path === undefined ? {} : { path }) });
      const reply = Object.assign(async (r: unknown) => {
        if (m.method === "removeProjectFile" && path && hub.files) {
          if (existsSync(hub.files.diskPath(path))) return reject(new Error("the removed file is still on disk"));
          hub.files.removes.push(path);
          hub.files.tree.delete(path);
        }
        resolve({ msg: r });
      }, { fail: async (t: string) => reject(new Error(t)) });
      void handler?.(msg, bytes, reply as never);
    }),
  };
  return { close, channel: channelAdapter(like, { on: (_e, listener) => { listeners.add(listener); return () => listeners.delete(listener); } }, limit), requests };
}

/** Opens a panel for `session` on the hub: registered with the host half, answering with the given `window.mochi`. */
export async function openPanel(hub: Hub, session: string, mochi: MochiLike, o: { limit?: number; scaler?: Scaler; deps?: Partial<RunDeps> } = {}) {
  const { channel, requests } = channelFor(hub, o.limit);
  const peer = `peer-${hub.panels.length + 1}`;
  await channel.request("register", { peer, session });
  const stop = answerRequests({
    channel, session, peer,
    run: (req: PanelRequest) => runPanelTool(req, {
      mochi, scaler: o.scaler ?? fakeScaler(), imageBytes: Math.max(16 * 1024, channel.limit - 8 * 1024),
      exportViaEditor: async () => ({ dir: "Hana/export", files: ["Hana.moc3", "Hana.model3.json"] }),
      writeInProject: async (into) => ({ dir: `Hana/${into}` }),
      ...o.deps,
    }),
  });
  const panel = { peer, session, channel, stop };
  hub.panels.push(panel);
  return { ...panel, requests };
}

/** Calls a tool of the host half's MCP server the way a session does: `tools/call` on the in-process transport. */
export async function callTool(hub: Hub, name: string, args: unknown, session = hub.callSession): Promise<{ content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean }> {
  hub.callSession = session;
  let onmessage: ((m: Record<string, unknown>) => void) | undefined;
  const replies = new Map<number, (m: Record<string, unknown>) => void>();
  const transport = {
    async start() {},
    async send(m: Record<string, unknown>) { replies.get(m.id as number)?.(m); },
    async close() {},
    set onmessage(fn: ((m: Record<string, unknown>) => void) | undefined) { onmessage = fn; },
    get onmessage() { return onmessage; },
  };
  await host.mcp.editor(transport);
  return new Promise((resolve, reject) => {
    replies.set(1, (m) => (m.error !== undefined ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result as never)));
    onmessage?.({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  });
}
