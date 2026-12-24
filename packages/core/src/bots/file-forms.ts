// The files form of a bot's message (`BOT_FILES` in basic-replies.ts): a closed `moss-bot` block of type `files` names files by path. The engine
// takes the block out of the message and shows the files as `send_file` does in a coding session (`reply_files`), so an app never sees the block and
// needs to know nothing of it. Kept apart from the forms an app draws: a path never reaches a phone.
import { REPLY_FILE_SEND_TOOL_MAX } from "@waifucave/moss-protocol";
import { isLocalTarget, sendFileEntries, writtenPlace, type ReplyFilesDeps } from "../sessions/reply-files";

/** One files block: the paths as the bot wrote them and its title. No paths: the block couldn't be read, or named none. */
export interface FileForm {
  files: string[];
  title?: string;
}

const BLOCK = /^```moss-bot[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$\n?/gm;
const TITLE_MAX = 500;

/** The block's files, or undefined for a block of any other type. */
function readForm(source: string): FileForm | undefined {
  let v: unknown;
  try { v = JSON.parse(source); } catch { return /"type"\s*:\s*"files?"/.test(source) ? { files: [] } : undefined; }
  if (v === null || typeof v !== "object") return undefined;
  const o = v as { type?: unknown; items?: unknown; path?: unknown; title?: unknown };
  if (o.type !== "files" && o.type !== "file") return undefined;
  const named = [...(o.path === undefined ? [] : [o.path]), ...(Array.isArray(o.items) ? o.items : o.items === undefined ? [] : [o.items])];
  const files = named.map((i) => (i !== null && typeof i === "object" ? (i as { path?: unknown }).path : i)).filter((p): p is string => typeof p === "string" && p.trim() !== "").map((p) => p.trim());
  const title = typeof o.title === "string" ? o.title.trim().slice(0, TITLE_MAX) : "";
  return { files: [...new Set(files)], ...(title === "" ? {} : { title }) };
}

/** A message without its files blocks, and the blocks in order; undefined when it has none. */
export function takeFileForms(text: string): { text: string; forms: FileForm[] } | undefined {
  if (!text.includes("```moss-bot")) return undefined;
  const forms: FileForm[] = [];
  const rest = text.replace(BLOCK, (block: string, source: string) => {
    const form = readForm(source);
    if (form === undefined) return block;
    forms.push(form);
    return "";
  });
  return forms.length === 0 ? undefined : { text: rest.replace(/\n{3,}/g, "\n\n").trim(), forms };
}

/** A message for another bot or a report, where a block shows nothing: the files' paths in words, each with the id the library keeps it under
 *  (`idOf`), which whoever reads it fetches it by. */
export function filesInWords(text: string, idOf: (path: string) => string | undefined = () => undefined): string {
  const taken = takeFileForms(text);
  if (taken === undefined) return text;
  const files = taken.forms.flatMap((f) => f.files);
  return [taken.text, ...(files.length === 0 ? [] : [`Files: ${files.map((f) => { const id = idOf(f); return id === undefined ? f : `${f} (${id})`; }).join(", ")}`])].filter((p) => p !== "").join("\n\n");
}

const OPENING = "```moss-bot";

/** A message as it is being written, without its files blocks: from the line that may open a block, what is written is held until it is
 *  known not to be one. The finished message says the whole, so what is still held at its end is dropped. */
export class FileFormStream {
  #held = "";
  #lineStart = true;

  /** What of the message can be shown now, given its next piece. */
  next(delta: string): string {
    this.#held += delta;
    let out = "";
    while (this.#held !== "") {
      if (this.#lineStart && this.#held.startsWith(OPENING)) {
        const close = /\n```[ \t]*\r?\n/.exec(this.#held);
        if (close === null) return out;
        const block = this.#held.slice(0, close.index + close[0].length);
        this.#held = this.#held.slice(block.length);
        if (takeFileForms(block) === undefined) out += block;
        this.#lineStart = block.endsWith("\n");
        continue;
      }
      if (this.#lineStart && OPENING.startsWith(this.#held)) return out;
      const nl = this.#held.indexOf("\n");
      const line = nl < 0 ? this.#held : this.#held.slice(0, nl + 1);
      out += line;
      this.#held = this.#held.slice(line.length);
      this.#lineStart = nl >= 0;
    }
    return out;
  }

  /** The message is over. */
  end(): void {
    this.#held = "";
    this.#lineStart = true;
  }
}

/** A bot's message to another session with a files block in it: the files into the library, their paths and ids in words. */
export async function messageWithFiles(text: string, checks: ReplyFilesDeps | undefined): Promise<string> {
  const named = takeFileForms(text)?.forms.flatMap((f) => f.files).filter(isLocalTarget).slice(0, REPLY_FILE_SEND_TOOL_MAX) ?? [];
  if (named.length === 0 || checks === undefined) return filesInWords(text);
  const { outcomes } = await sendFileEntries(named.map((given) => ({ given, check: { place: writtenPlace(given), picture: false } })), "attach", checks);
  return filesInWords(text, (path) => outcomes.find((o) => o.given === path)?.entry?.file);
}
