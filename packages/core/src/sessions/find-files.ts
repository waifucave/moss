import { randomUUID } from "node:crypto";
import type { Caller, SessionView } from "@waifucave/moss-protocol";
import { plainWords } from "@waifucave/moss-plugin-sdk/plain";
import { ContractError } from "../contracts/common";
import { sessionFolder, type PanelAccess } from "./session-folder";

type Query = { id: string; query: string; mode: "name" | "content" | "both"; cursor?: string; limit?: number };
type Hit = { path: string; folder: boolean; line?: number; text?: string };
type Frame = { path: string; offset: number; entries: { name: string; folder: boolean }[]; next?: number; at: number; line: number };
type Search = { key: string; expires: number; stack: Frame[]; cut: boolean };
const frame = (path: string, offset = 0): Frame => ({ path, offset, entries: [], at: 0, line: 0 });
const MAX_TEXT = 8 * 1024 * 1024; // The tree's grep limit for one file.
const expired = () => new ContractError("not_found", "This search ended. Search again to read the current folder.");

/** Search only what this phone could ask for through session.files. The continuation is an opaque,
 *  one-use handle on this connection. No content survives between pages. Read permissions are checked again. */
export function folderSearch() {
  const active = new WeakMap<object, Map<string, Search>>();
  return async (access: PanelAccess, view: SessionView, caller: Caller, connection: object, q: Query) => {
    const folder = sessionFolder(access, view, caller);
    const key = JSON.stringify([view.id, view.root, view.computer, q.query, q.mode]);
    const pages = active.get(connection) ?? new Map<string, Search>();
    for (const [id, page] of pages) if (page.expires < Date.now()) pages.delete(id);
    const search: Search | undefined = q.cursor === undefined
      ? { key, expires: 0, stack: [frame("")], cut: false }
      : pages.get(q.cursor);
    if (!search || search.key !== key) throw expired();
    if (q.cursor) pages.delete(q.cursor);
    const hits: Hit[] = [], needle = q.query.toLowerCase(), named = plainWords(q.query), limit = q.limit ?? 30;
    const stack = search.stack;
    let read = 0, examined = 0;
    const started = Date.now();
    while (stack.length && hits.length < limit && examined < 256 && read < MAX_TEXT && (examined === 0 || Date.now() - started < 1500)) {
      const current = stack[stack.length - 1]!;
      if (!current.entries.length) {
        try {
          const page = await folder.read(current.path, current.offset);
          if (!("entries" in page)) throw expired();
          current.entries = page.entries;
          if (page.next !== undefined) current.next = page.next;
        } catch (e) {
          if (!current.path) throw e;
          stack.pop(); search.cut = true; continue;
        }
      }
      const child = current.entries[current.at];
      if (!child) {
        stack.pop();
        if (current.next !== undefined && current.next > current.offset) stack.push(frame(current.path, current.next));
        continue;
      }
      examined++;
      const path = current.path ? current.path + "/" + child.name : child.name;
      const resume = current.line;
      current.at++; current.line = 0;
      if (path.length > 4096) { search.cut = true; continue; }
      if (!resume && q.mode !== "content" && plainWords(child.name).includes(named) && await folder.allowed(path)) {
        hits.push({ path, folder: child.folder });
      }
      if (child.folder) {
        if (stack.length < 64) stack.push(frame(path));
        else search.cut = true;
        continue;
      }
      if (q.mode === "name") continue;
      if (hits.length >= limit) { current.at--; current.line = 1; break; }
      try {
        const first = await folder.read(path, 0);
        if (!("data" in first) || first.size > MAX_TEXT) { search.cut = true; continue; }
        const chunks = [Buffer.from(first.data, "base64")];
        read += chunks[0]!.length;
        if (chunks[0]!.subarray(0, 8192).includes(0)) continue;
        let next = first.next;
        while (next !== undefined) {
          const page = await folder.read(path, next);
          if (!("data" in page) || page.size !== first.size || page.modified !== first.modified ||
              (page.next !== undefined && page.next <= next)) throw expired();
          const bytes = Buffer.from(page.data, "base64");
          chunks.push(bytes); read += bytes.length; next = page.next;
        }
        const body = Buffer.concat(chunks).toString("utf8");
        let line = 1, start = 0;
        while (start < body.length) {
          const end = body.indexOf("\n", start);
          if (line >= resume) {
            const text = body.slice(start, end < 0 ? body.length : end).replace(/\r$/, "");
            const at = text.toLowerCase().indexOf(needle);
            if (at >= 0) {
              const from = Math.max(0, at - 60);
              hits.push({ path, folder: false, line, text: text.slice(from, from + 320) });
              if (hits.length >= limit) {
                if (end >= 0 && end + 1 < body.length) { current.at--; current.line = line + 1; }
                break;
              }
            }
          }
          if (end < 0) break;
          line++; start = end + 1;
        }
      } catch { search.cut = true; }
    }
    if (!stack.length) return { hits, cut: search.cut };
    if (pages.size >= 4) pages.delete(pages.keys().next().value!);
    const next = randomUUID();
    search.expires = Date.now() + 120_000;
    pages.set(next, search); active.set(connection, pages);
    return { hits, cut: search.cut, next };
  };
}
