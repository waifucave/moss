// `get_file`: a session or a bot brings a file it was given into its own folder, by the id the library keeps it under, wherever it was sent
// from and whether or not that environment is on. Given: the id stands in this session's own conversation, in a message to it or on a file it
// showed itself. A coding session has it loaded, as send_file; a bot finds it through Glossary (`ON_DEMAND_CORE_TOOLS`).
import { randomBytes } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { bytesText } from "../computers/copy-room";
import { cleanFileName } from "../bots/staged-files";
import { ContractError } from "../contracts/common";
import { awayWords, type OutOf } from "../links/away";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import type { KeptFiles } from "./kept-files";

export const GET_FILE_TOOL = "get_file";
export const FILE_IDS = /\bfile_[0-9a-f]{32}\b/g;
const PIECE = 3 * 1024 * 1024;

/** After a message that names files: how the session it goes to gets them. */
export function filesNamedLine(text: string): string {
  return new RegExp(FILE_IDS.source).test(text) ? `\n(${GET_FILE_TOOL} brings a file_… of this message here.)` : "";
}

/** The ids this session was given. */
export function givenTo(records: readonly { type: string; event?: { type: string; [k: string]: unknown }; input?: unknown }[], id: string): boolean {
  return records.some((r) => (r.type === "input" ? JSON.stringify(r.input ?? null).includes(id)
    : r.type === "driver" && (r.event?.type === "reply_files" || r.event?.type === "assistant_message") && Array.isArray(r.event["files"]) && r.event["files"].some((f) => (f as { file?: unknown } | null)?.file === id)));
}

export interface GetFileDeps {
  kept(): KeptFiles | undefined;
  /** Whether an environment was one of the person's and isn't any more. */
  out: OutOf | undefined;
  /** Whether the session was given it: its conversation says so, here or, of an agent placed here, on its bot's environment. */
  given(id: string): boolean | Promise<boolean>;
  session: string;
  /** The session's own folder for what comes to it, here. */
  folder: string;
  /** How the session names a place of this environment's. */
  said(path: string): string;
}

export function getFileTool(d: GetFileDeps): CoreToolDef {
  const fail = (text: string) => ({ text, isError: true });
  return {
    name: GET_FILE_TOOL,
    description: "Brings a file of a message here by its file_… id, wherever it was sent from; answers its path.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "The file_… id as the message has it." } }, required: ["id"], additionalProperties: false },
    async run(input, extra) {
      const id = String((input as { id?: unknown } | null)?.id ?? "").trim(), kept = d.kept();
      if (new RegExp(`^${FILE_IDS.source}$`).exec(id) === null) return fail("get_file takes id: a file_… id as a message has it.");
      try {
        if (kept === undefined || !(await d.given(id))) return fail(`${id} isn't a file of this conversation.`);
      } catch (err) { return fail(`${id} couldn't be looked up: ${err instanceof ContractError ? err.message : "try again in a moment."}`); }
      const w = await kept.where(id);
      if ("gone" in w) return fail("The person deleted that file from the library.");
      if ("away" in w) return fail(awayWords(w.away, { out: d.out, there: "that file is there" }));
      if ("none" in w) return fail("The library doesn't have that file.");
      const dir = join(d.folder, `got-${randomBytes(6).toString("hex")}`), path = join(dir, cleanFileName(w.file.name));
      try {
        if (!(await kept.room(w.file.size))) return fail(`There isn't room here for ${w.file.name} (${bytesText(w.file.size)}).`);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const h = await open(path, "wx", 0o600);
        try {
          for (let at = 0; at < w.file.size; ) {
            if (extra?.signal?.aborted) throw new ContractError("cancelled", "stopped");
            const piece = await kept.piece(w, at, PIECE, d.session);
            if (piece.length === 0) throw new ContractError("failed", "the file ended early");
            await h.write(piece, 0, piece.length, at);
            at += piece.length;
          }
        } finally { await h.close(); }
        return { text: `${d.said(path)} (${w.file.name}, ${bytesText(w.file.size)})`, isError: false };
      } catch (err) {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
        return fail(`${w.file.name} couldn't be brought here: ${err instanceof ContractError ? err.message : "it couldn't be written"}`);
      }
    },
  };
}
