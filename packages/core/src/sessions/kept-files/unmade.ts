// What the person sent to a bot and the library never took (until 12-24 a bot's own folder, where such a file lies, was refused): its id stands in the
// conversation, and the file where it was put. The library takes it under that id while it is still what was sent. One that isn't stays "not kept".
import { open, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { KeptFileId } from "@waifucave/moss-protocol";
import { z } from "zod";
import type { KeptFiles } from "./index";

/** Looked for this far back in a conversation, and no older than this. */
const TAIL = 8 * 1024 * 1024, SINCE_MS = 30 * 86_400_000;
const Ref = z.object({ path: z.string().min(1).max(4_096), file: KeptFileId });
const Said = z.object({ ts: z.number(), type: z.literal("input"), input: z.object({ from: z.literal("user"), files: z.array(z.unknown()).optional(), images: z.array(z.unknown()).optional() }) });

export interface SentTo { id: string; bot?: string; /** Its record on this disk. */ log: string; /** Why it may not read a file, as at the sending. */ refused(real: string): Promise<string | undefined>; /** A path of the message as one on this disk. */ local(path: string): string | undefined }

/** Answers how many it took. */
export async function bringUnmade(o: { kept: Pick<KeptFiles, "bring">; sessions: readonly SentTo[]; now(): number }): Promise<number> {
  let took = 0;
  for (const s of o.sessions) {
    for (const line of (await tail(s.log)).split("\n")) {
      if (!line.includes('"file":"file_')) continue;
      let said: z.infer<typeof Said>;
      try { said = Said.parse(JSON.parse(line)); } catch { continue; }
      if (o.now() - said.ts > SINCE_MS) continue;
      for (const raw of [...(said.input.files ?? []), ...(said.input.images ?? [])]) {
        const ref = Ref.safeParse(raw).data, path = ref === undefined ? undefined : isAbsolute(ref.path) ? ref.path : s.local(ref.path);
        if (ref === undefined || path === undefined) continue;
        const took1 = await o.kept.bring(ref.file, {
          name: basename(path), by: "person", session: s.id, ...(s.bot === undefined ? {} : { bot: s.bot }),
          from: { path, refused: async (real) => ((await stat(real)).mtimeMs > said.ts ? "it was changed since" : s.refused(real)) },
        });
        if (took1) took++;
      }
    }
  }
  return took;
}

async function tail(path: string): Promise<string> {
  const h = await open(path, "r").catch(() => undefined);
  if (h === undefined) return "";
  try {
    const size = (await h.stat()).size, from = Math.max(0, size - TAIL), buf = Buffer.alloc(size - from);
    return buf.subarray(0, (await h.read(buf, 0, buf.length, from)).bytesRead).toString("utf8");
  } finally { await h.close(); }
}
