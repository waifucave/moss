// `UploadFiles`: a bot puts files into the person's library (spec §9.1 "a sent file goes into the library") and gets an id for each, which it attaches to a
// message, names to another session or keeps for later. Checked as the bot's own sending is; the person sees nothing of it but in their library.
import { REPLY_FILE_SEND_TOOL_MAX } from "@waifucave/moss-protocol";
import { bytesText } from "../../computers/copy-room";
import type { CoreToolDef } from "../../runtime-sdk/turn-loop/servers";
import { libraryKind } from "../../sessions/library/kinds";
import type { SentFileOutcome } from "../../sessions/reply-files";

export const UPLOAD_TOOL = "UploadFiles";
const MOST = 4 * REPLY_FILE_SEND_TOOL_MAX;

/** What an upload brought, one line a file. */
export function uploadLines(done: readonly SentFileOutcome[]): string[] {
  const ja = Intl.DateTimeFormat().resolvedOptions().locale.startsWith("ja");
  return done.map((o) => {
    if (o.entry?.file !== undefined) return `${o.entry.file} · ${o.entry.name} · ${libraryKind(o.entry.name)}${o.entry.size === undefined ? "" : ` · ${bytesText(o.entry.size)}`}`;
    if (o.notKept !== undefined && ja) return `${o.given} は${o.notKept === "large" ? "1 GB を超えています" : "ディスクの空き容量が足りません"}。ライブラリ ID がないため添付できません。別の環境に送るには transfer_files を使ってください。`;
    if (o.notKept !== undefined) return `${o.given} is ${o.notKept === "large" ? "too large for the library (1 GB at most)" : "not in the library, the disk has no room for it"}. There is no library id to attach. Use transfer_files to send it to another environment.`;
    return `Not uploaded: ${o.given}: ${o.refused ?? o.entry?.reason ?? "it couldn't be copied now, try again"}`;
  });
}

/** `upload`: undefined where this conversation keeps nothing in the library. */
export function uploadTool(upload: (paths: readonly string[]) => Promise<readonly SentFileOutcome[] | undefined>): CoreToolDef {
  return {
    name: UPLOAD_TOOL,
    description: "Puts files or pictures into the person's library and answers with an id (file_…) for each, to attach to a message or name to another session. The person is shown nothing.",
    inputSchema: {
      type: "object",
      properties: { paths: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MOST, description: "Full paths on the environment you work on." } },
      required: ["paths"],
      additionalProperties: false,
    },
    async run(input) {
      const given = (input as { paths?: unknown } | null)?.paths, listed = typeof given === "string" ? [given] : given;
      const paths = Array.isArray(listed) && listed.every((p) => typeof p === "string") ? [...new Set((listed as string[]).map((p) => p.trim()).filter((p) => p !== ""))] : [];
      if (paths.length === 0 || paths.length > MOST) return { text: `paths is a list of 1 to ${MOST} file paths.`, isError: true };
      const done = await upload(paths);
      if (done === undefined) return { text: Intl.DateTimeFormat().resolvedOptions().locale.startsWith("ja")
        ? "この会話ではライブラリに保存されません。添付に必要なライブラリ ID を取得できません。"
        : "This conversation keeps nothing in the library. There is no library id to attach.", isError: true };
      const kept = done.filter((o) => o.entry?.file !== undefined);
      return {
        text: uploadLines(done).join("\n"), isError: kept.length === 0,
        fields: { files: kept.map((o) => ({ id: o.entry!.file!, name: o.entry!.name, kind: libraryKind(o.entry!.name), size: o.entry!.size, path: o.given })) },
      };
    },
  };
}
