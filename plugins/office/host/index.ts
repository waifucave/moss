// The Office plugin's host half (`host.entry`): it holds a channel to each open panel frame, keeps the file waiting for
// an editor that isn't up yet, reads and writes documents for the panels (a page's own calls are capped well under a
// document's size), and serves the `office` MCP server whose tools a bot uses on the open document.
//
// Exports (the plugin SDK's `HostModule`):
//   start(api) / stop()   accepts the panels' channels
//   ui.hello              what a panel calls before it opens its channel: it starts this half and waits until it accepts
//   ui.open               the Files panel's preview press: reads the file and hands it to its editor's panel
//   mcp.office            the bot's tools (tools.ts); their instructions are the manifest's (instructions.md)
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acceptChannels, type Channel, type ChannelAcceptHandle, type HostPluginApi } from "@waifucave/moss-plugin-sdk";
import type { McpServerTransport } from "@waifucave/moss-plugin-sdk";
import { appById, appForFile, appForMediaType, baseName } from "../shared/apps";
import { CHANNEL, type ToHost, type WriteAnswer } from "../shared/wire";
import { readWhole, writeDocument, writeInPlace, SaveGuards, type FileCalls } from "./files";
import { Frames } from "./frames";
import { serveMcp } from "./mcp";
import { Headless, type Runner } from "./headless";
import { runTool, TOOLS } from "./tools";

let api: HostPluginApi | undefined;
let accepting: ChannelAcceptHandle | undefined;
let frames: Frames | undefined;
/** What each open document held when it was opened: a write back to its file is checked against it. */
const guards = new SaveGuards();

const filesOf = (a: HostPluginApi | undefined): FileCalls => {
  const f = a?.files;
  if (f === undefined) throw new Error("the Office plugin has no access to files");
  return f;
};

/** A panel's own requests over its channel: a write of a document it saved (to the file it came from, or a file the
 *  person picked with Save as…). Made as the plugin, from the person's own Save. A write back to the file the document
 *  was opened from is refused, with the file left as it was, when the editor's package lacks content the opened one had
 *  (the answer says what: save-guard.ts); a file the person picked is the person's choice and is written as it is. */
export function servePanel(channel: Channel, files: () => FileCalls, held: SaveGuards = guards): void {
  channel.on(async (msg, bytes, reply) => {
    const m = msg as ToHost;
    if (m?.op === "checked" && typeof m.path === "string") {
      held.settle(m.path, m.id, m.result);
      return void (await reply?.({ ok: true }));
    }
    if (m?.op !== "write" || reply === undefined) return;
    if (bytes === undefined) return void reply.fail("no bytes to write");
    if (m.to.kind === "path") {
      const w = await writeInPlace(files(), held, m.to.path, bytes);
      const answer: WriteAnswer = w.written ? { ok: true, bytes: bytes.length } : { ok: false, refused: w.refused };
      return void (await reply(answer));
    }
    await writeDocument(files(), m.to.token, bytes);
    await reply({ ok: true, bytes: bytes.length } satisfies WriteAnswer);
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
  headless?.forgetAll();
  headless = undefined;
}

const ready = (): Frames => frames ?? (() => { throw new Error("the Office plugin isn't started"); })();

export const ui = {
  /** Resolves once this half accepts the panels' channels. */
  async hello(): Promise<{ ok: true }> {
    if (accepting === undefined) throw new Error("the Office plugin isn't started");
    await accepting.opened;
    return { ok: true };
  },
  /** `{ path, mediaType?, app?, discard? }` from the preview's press: the file goes to its editor's panel (now, or when
   *  it's up). A panel with unsaved work refuses it unless `discard` (the person said yes on the preview's question). */
  async open(args: unknown): Promise<{ delivered: boolean; app: string; unsaved?: string; failed?: string; session?: string }> {
    const a = (args ?? {}) as { path?: unknown; mediaType?: unknown; app?: unknown; discard?: unknown };
    if (typeof a.path !== "string" || a.path === "") throw new Error("open needs a path");
    const app = (typeof a.app === "string" ? appById(a.app) : undefined) ?? (typeof a.mediaType === "string" ? appForMediaType(a.mediaType) : undefined) ?? appForFile(a.path);
    if (app === undefined) throw new Error(`${baseName(a.path)}: no Office editor opens it`);
    const bytes = await readWhole(filesOf(api), a.path);
    // Kept as the document's baseline only once the panel has taken the open.
    const prep = await guards.prepare(a.path, bytes);
    const { notes, blocked } = prep.opened;
    const r = await ready().open(app, { name: baseName(a.path), path: a.path, bytes, ...(notes.length > 0 ? { notes } : {}), ...(blocked !== undefined ? { blocked } : {}), guard: { id: prep.id, accept: prep.accept } }, undefined, a.discard === true);
    if ("refused" in r) return { delivered: false, app: app.id, unsaved: r.refused };
    if ("failed" in r) return { delivered: false, app: app.id, failed: r.failed };
    // Where it went: the session whose tab holds the panel that took it, for the preview to say.
    const session = r.delivered ? r.frame.session : undefined;
    return { delivered: r.delivered, app: app.id, ...(session !== undefined ? { session } : {}) };
  },
};

/** The engine's `outside.run` as the program runner: a staged program (named in the manifest's `host.outside.programs`) run from MOSS's verified copy, in the copy's folder. */
const runnerOf = (a: HostPluginApi): Runner => async (program, args, cwd, timeoutMs) => {
  const run = a.outside?.run;
  if (run === undefined) throw new Error("this MOSS can't run a program outside the plugin's sandbox");
  const r = await run(program, args, { cwd, timeoutMs });
  return { code: r.code ?? -1, stdout: r.stdout, stderr: r.stderr, ...(r.timedOut === true ? { timedOut: true } : {}), ...(r.truncated === true ? { overCap: true } : {}) };
};

/** The tools without a panel: one per plugin process, so a document's copy outlives one tool call. */
let headless: Headless | undefined;
const headlessOf = (a: HostPluginApi): Headless =>
  (headless ??= new Headless({ files: filesOf(a), guards, run: runnerOf(a), tmpRoot: join(tmpdir(), "office-headless") }));

export const mcp = {
  office: (transport: McpServerTransport, a: HostPluginApi) =>
    serveMcp(transport, {
      name: "office",
      version: "1.0.0",
      tools: TOOLS,
      call: (name, args) => runTool({ frames: ready(), files: filesOf(a), guards, headless: headlessOf(a) }, name, args),
    }),
};
