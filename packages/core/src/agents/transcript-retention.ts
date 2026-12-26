// Only the extra logs the bot can read. The session, the person's messages, outputs, and the engine's
// own record for resuming it live elsewhere. A folder with anything else in it is left alone.
import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { SessionView } from "@waifucave/moss-protocol";
import type { DurableSessionHost } from "../sessions/durable-host";
import { botSegment, TRANSCRIPT_FILE_NAMES } from "./transcript";

export const BOT_TRANSCRIPTS = { count: 100, bytes: 512 * 1024 * 1024 };
type Host = Pick<DurableSessionHost, "get" | "keptHere">;

function finished(v: SessionView, bot: string): boolean {
  return v.kind === "agent" && v.bot === bot && !v.listed && !v.pinned && !v.archived && !v.label && v.pins === undefined &&
    (v.status === "idle" || v.status === "stopped" || v.status === "failed") && !v.waiting && !v.queued &&
    !v.needsYou?.cards && !v.needsYou?.questions && !v.subagents?.some((s) => s.state === "running") && !v.terminals?.some((t) => t.running);
}

export async function trimTranscripts(home: string, bot: string, host: Host, limits = BOT_TRANSCRIPTS): Promise<void> {
  let top = home;
  for (const step of ["bots", botSegment(bot), "agents"]) {
    top = join(top, step);
    if (!await lstat(top).then((s) => s.isDirectory(), () => false)) return;
  }
  const rows: { id: string; at: number; path: string; files: string[]; size: number }[] = [];
  let total = 0;
  for (const dir of await readdir(top, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const id = dir.name, v = host.get(id);
    if (!v || !finished(v, bot) || !host.keptHere(id)) continue;
    const path = join(top, id);
    const files = await readdir(path, { withFileTypes: true }).catch(() => []);
    if (!files.length || !files.every((f) => f.isFile() && TRANSCRIPT_FILE_NAMES.has(f.name))) continue;
    const names = files.map((f) => join(path, f.name));
    const sizes = await Promise.all(names.map((file) => lstat(file).then((s) => s.size, () => NaN)));
    const size = sizes.reduce((n, b) => n + b, 0);
    if (!Number.isFinite(size)) continue;
    rows.push({ id, at: v.updatedAt, path, files: names, size });
    total += size;
  }
  rows.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  let count = rows.length;
  for (const row of rows) {
    if (count <= limits.count && total <= limits.bytes) break;
    const v = host.get(row.id);
    if (!v || v.updatedAt !== row.at || !finished(v, bot) || !host.keptHere(row.id)) continue;
    // Remove only the writer's named files. Anything added by the person stays, as does its folder.
    await Promise.all(row.files.map((file) => unlink(file).catch(() => {})));
    await rmdir(row.path).catch(() => {});
    count--;
    total -= row.size;
  }
}

/** Once after a burst of finishes, with a second pass if another one ended during the first. */
export function watchTranscripts(home: string, host: Host & Pick<DurableSessionHost, "watch">): () => void {
  const due = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  const run = async () => {
    busy = true;
    for (const bot of due) {
      due.delete(bot);
      await trimTranscripts(home, bot, host).catch(() => {});
    }
    busy = false;
  };
  const off = host.watch((v) => {
    if (!v.bot || !finished(v, v.bot) || !host.keptHere(v.id)) return;
    due.add(v.bot);
    if (!busy && !timer) {
      timer = setTimeout(() => { timer = undefined; void run(); }, 5_000);
      timer.unref?.();
    }
  });
  return () => { off(); clearTimeout(timer); due.clear(); };
}
