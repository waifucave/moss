// A coding session as a file to keep or share (`session.export`, `sessions.read` and the person's press): what the window shows
// of it, written as Markdown where the person chooses in main's own save dialog. The page learns the file's name, never a path.
//
// In the file: the person's messages, the agent's answers, and each step by its title with whether it failed. Left out: what
// a step was given and what it printed, the agent's thinking and the engine's own notes, which hold far more than a reader
// asked for; pictures and files are named, not carried. Nothing leaves this computer: it is a file, no link and no upload.
import { randomBytes } from "node:crypto";
import { open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { neutralised, obj, type TreeRoute } from "./tree-calls";

const PAGE = 100;

/** The session's events, the oldest first, read back a page at a time. */
export async function wholeHistory(request: TreeRoute["request"], id: string): Promise<Record<string, unknown>[]> {
  const pages: Record<string, unknown>[][] = [];
  let before: number | undefined;
  for (;;) {
    const got = obj(await request("session.history", { id, limit: PAGE, ...(before === undefined ? {} : { before }) }));
    const events = (Array.isArray(got.events) ? got.events : []).map(obj);
    pages.push(events);
    const first = events[0]?.seq;
    if (got.hasMore !== true || typeof first !== "number" || first === before) break;
    before = first;
  }
  return pages.reverse().flat();
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
/** A line of its own: no line breaks, and nothing that reads as Markdown's own marks. */
const line = (v: unknown, max = 300): string => neutralised(text(v), max).replace(/\s+/g, " ").replace(/([\\`*_[\]<>])/g, "\\$1");
const when = (v: unknown): string => (typeof v === "number" && Number.isFinite(v) ? `${new Date(v).toISOString().slice(0, 16).replace("T", " ")} UTC` : "");

/** The conversation as Markdown. Pure: the same events are the same text. */
export function exportText(session: Record<string, unknown>, events: readonly Record<string, unknown>[], agent: string): string {
  const failed = new Set(events.filter((e) => e.type === "tool_result" && e.isError === true).map((e) => e.callId));
  const unsent = new Set(events.filter((e) => e.type === "message_delivery" && e.state === "not_delivered").flatMap((e) => (Array.isArray(e.messages) ? e.messages : [])));
  // Taken back by the person before it ran: it was never part of the conversation.
  const back = new Set(events.filter((e) => e.type === "message_delivery" && e.takenBack === true).flatMap((e) => (Array.isArray(e.messages) ? e.messages : [])));
  const facts = [["Folder", text(session.root).split("/").at(-1)], ["Branch", session.branch], ["Environment", session.computer], ["Agent", agent], ["Model", session.model], ["Started", when(session.startedAt)]]
    .filter(([, v]) => text(v) !== "").map(([k, v]) => `- ${k}: ${line(v)}`);
  const out: string[] = [`# ${line(session.title) || "Session"}`, facts.join("\n")];
  let speaker = "";
  let steps: string[] = [];
  const flush = () => { if (steps.length > 0) out.push(steps.join("\n")); steps = []; };
  const say = (who: string, at: unknown, body: string) => {
    flush();
    if (body === "") return;
    // An answer in several pieces, with steps between, is under one heading; each message of the person's has its own.
    if (who !== speaker || who !== agent) out.push(`## ${who}${when(at) === "" ? "" : ` (${when(at)})`}`);
    speaker = who;
    out.push(body);
  };
  for (const e of events) {
    switch (e.type) {
      case "user_message": {
        const pictures = Array.isArray(e.images) ? e.images.length : 0;
        const files = (Array.isArray(e.files) ? e.files : []).map((f) => line(basename(text(obj(f).path).replaceAll("\\", "/")), 120)).filter((f) => f !== "");
        const more = [...(pictures > 0 ? [pictures === 1 ? "1 picture" : `${pictures} pictures`] : []), ...files];
        if (back.has(e.seq)) break;
        say("You", e.sentAt ?? e.ts, [text(e.text), ...(more.length > 0 ? [`Attached: ${more.join(", ")}`] : []), ...(unsent.has(e.seq) ? ["This message wasn't delivered."] : [])].filter((t) => t !== "").join("\n\n"));
        break;
      }
      case "assistant_message": say(agent, e.ts, text(e.text)); break;
      case "bot_message": say(line(e.from, 80), e.ts, text(e.text)); break;
      case "agent_message": say(line(e.agent, 80), e.ts, text(e.text)); break;
      case "session_message": say("Another session", e.ts, text(e.text)); break;
      case "tool_call": {
        const title = line(e.displayTitle) || line(e.name, 120);
        if (title === "") break;
        if (speaker !== agent) { flush(); out.push(`## ${agent}${when(e.ts) === "" ? "" : ` (${when(e.ts)})`}`); speaker = agent; }
        steps.push(`${typeof e.parentCallId === "string" ? "  " : ""}- ${title}${failed.has(e.callId) ? " (failed)" : ""}`);
        break;
      }
    }
  }
  flush();
  return `${out.filter((t) => t !== "").join("\n\n")}\n`;
}

/** A file name from the session's title that every system takes. */
function fileStem(title: unknown): string | undefined {
  const name = neutralised(text(title), 80).replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
  return name === "" || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name) ? undefined : name;
}

export function exportName(title: unknown): string {
  return (fileStem(title) ?? "Session") + ".md";
}

/** Windows takes no file in the place of one that any program has open at that moment (a virus scanner, the search index): it is waited for, as the engine's
 *  own saves wait, 5.6 s in all. Elsewhere, for any other refusal, and where a folder stands there, once. */
const HELD_WAITS = [25, 50, 100, 200, 400, 800, 1000, 1000, 1000, 1000];
export interface PutInPlace { platform?: NodeJS.Platform; rename?(from: string, to: string): Promise<void>; waits?: readonly number[] }
async function putInPlace(from: string, to: string, o: PutInPlace): Promise<void> {
  const waits = (o.platform ?? process.platform) === "win32" ? o.waits ?? HELD_WAITS : [];
  for (let i = 0; ; i++) {
    try { return await (o.rename ?? rename)(from, to); } catch (err) {
      if (i >= waits.length || !["EPERM", "EACCES", "EBUSY"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
      if ((await stat(to).catch(() => undefined))?.isDirectory() === true) throw err;
      await new Promise((r) => setTimeout(r, waits[i]));
    }
  }
}

/** Whole or not at all: beside the place chosen, then in its place (the dialog asked before it takes another file's). */
export async function writeWhole(path: string, body: string | Buffer, o: PutInPlace = {}): Promise<void> {
  const beside = join(dirname(path), `.${basename(path).slice(0, 80)}-${randomBytes(6).toString("hex")}`);
  try {
    const file = await open(beside, "wx");
    try {
      // In pieces: on Windows one write of a large file's whole contents waits for the disk.
      const bytes = typeof body === "string" ? Buffer.from(body) : body;
      for (let at = 0; at < bytes.length;) {
        const { bytesWritten } = await file.write(bytes, at, Math.min(8 * 1024 * 1024, bytes.length - at), at);
        if (bytesWritten === 0) throw new Error(`nothing more was written after ${at} of ${bytes.length} bytes`);
        at += bytesWritten;
      }
      await file.sync();
    } finally { await file.close(); }
    await putInPlace(beside, path, o);
  } catch (err) {
    await rm(beside, { force: true }).catch(() => {});
    throw err;
  }
}

export async function sessionExport(r: TreeRoute, windowId: number): Promise<{ saved: string } | { cancelled: true }> {
  const { id, ...rest } = obj(r.params);
  if (typeof id !== "string" || id === "" || Object.keys(rest).length > 0) throw r.refuse("which session?");
  if (r.saveAs === undefined) throw r.refuse("a file can't be saved here");
  const session = obj(obj(await r.request("session.get", { id })).session);
  if (session.kind !== "coding" && session.kind !== "agent") throw r.refuse("only a coding session is exported");
  const name = fileStem(session.title);
  const path = await r.saveAs(windowId, name ? name + ".md" : exportName(r.exportFallback?.()), [{ name: "Markdown", extensions: ["md"] }]);
  if (path === undefined) return { cancelled: true };
  const listed = await r.request("agent.backends", {}).then(obj, () => ({}) as Record<string, unknown>);
  const agent = (Array.isArray(listed.backends) ? listed.backends : []).map(obj).find((b) => b.id === session.backend)?.name;
  const body = exportText(session, await wholeHistory(r.request, id), line(agent, 80) || "Agent");
  try { await writeWhole(path, body); } catch (err) {
    const code = (err as { code?: unknown }).code;
    throw r.refuse(code === "ENOSPC" ? "The disk is full. Nothing was saved." : code === "EACCES" || code === "EPERM" || code === "EROFS" ? "That folder can't be written to. Choose another." : "The file couldn't be saved.");
  }
  return { saved: basename(path) };
}
