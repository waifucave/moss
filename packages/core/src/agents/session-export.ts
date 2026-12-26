// Agents with a session command instead of individual transcript files. The move owns the staging folder and
// removes it on either outcome. Only the agent touches its database. Output never goes to an error or the log.
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ContractError } from "../contracts/common";
import { openElsewhere, type SavedLook, type SavedSessionsOptions } from "./saved-sessions";

const Args = z.array(z.string().min(1).max(128)).min(1).max(16);
export const ExportCommands = z.strictObject({
  export: Args.refine((a) => a.includes("{id}")),
  import: Args.refine((a) => a.includes("{file}") && a.includes("{root}")),
});
const MAX = 32 * 1024 * 1024;
const SID = /^[A-Za-z0-9_][A-Za-z0-9_-]{7,127}$/;
const refuse = (why: string) => new ContractError("refused", why);

/** Match the id and message list without copying or rewriting the conversation. */
function conversation(text: string | undefined, sid: string): { info: { id: string }; messages: { info: { id: string }; parts?: { id: string }[] }[] } | undefined {
  if (!text) return;
  try {
    const data = JSON.parse(text);
    if (data?.info?.id === sid && Array.isArray(data.messages) && data.messages.every((m: { info?: { id?: string } }) => typeof m?.info?.id === "string")) return data;
  } catch { /* an incomplete export */ }
  return;
}

// Back on an environment it left before, its old session and messages still exist. Give the incoming records
// fresh ids in the agent's format, preserving their order and references. Never change words or tool inputs.
function fresh(data: NonNullable<ReturnType<typeof conversation>>): { text: string; id: string } {
  const ids = new Map<string, string>();
  const add = (old: string) => {
    if (typeof old !== "string" || !/^[a-z]+_[a-zA-Z0-9]+$/.test(old)) throw refuse("The earlier session is still here and its copy couldn't be named.");
    ids.set(old, old.slice(0, Math.max(old.indexOf("_") + 1, old.length - 12)) + randomBytes(6).toString("hex"));
  };
  add(data.info.id);
  for (const m of data.messages) {
    add(m.info.id);
    for (const p of m.parts ?? []) add(p.id);
  }
  const remap = (obj: object) => {
    for (const [k, v] of Object.entries(obj)) if ((k === "id" || k.endsWith("ID")) && typeof v === "string" && ids.has(v)) Object.assign(obj, { [k]: ids.get(v) });
  };
  remap(data.info);
  for (const m of data.messages) {
    remap(m.info);
    for (const p of m.parts ?? []) remap(p);
  }
  return { text: JSON.stringify(data), id: data.info.id };
}

export class ExportedSessions {
  constructor(private readonly o: SavedSessionsOptions & { decl: z.infer<typeof ExportCommands> }) {}
  get name() { return this.o.name; }
  async signedIn(): Promise<undefined> { return undefined; }

  async #export(sid: string) {
    if (!SID.test(sid)) throw refuse(`${this.name} didn't give this session a usable id.`);
    const text = await this.o.command?.(this.o.decl.export.map((s) => s === "{id}" ? sid : s), MAX);
    const data = conversation(text, sid);
    if (!text || !data) throw refuse(`${this.name} couldn't export this session.`);
    return { text, ids: data.messages.map((m) => m.info.id), stamp: createHash("sha256").update(text).digest("hex") };
  }

  async look(sid: string, _root: string, was?: string, dir?: string): Promise<SavedLook> {
    const { text, stamp } = await this.#export(sid);
    if (was !== undefined && stamp !== was) throw refuse(openElsewhere(this.name));
    if (!dir) return { files: [], stamp, exported: true };
    const rel = `${sid}.json`, path = join(dir, rel);
    await writeFile(path, text, { flag: "wx", mode: 0o600 });
    return { files: [{ path, rel, size: Buffer.byteLength(text), mode: 0o600 }], stamp };
  }

  async still(sid: string, _root: string, stamp: string): Promise<boolean> {
    return (await this.#export(sid)).stamp === stamp;
  }

  async importSession(files: readonly { rel: string; from: string; size: number }[], sid: string, root: string, canRename = true): Promise<string> {
    const file = files[0];
    const failed = () => refuse(`${this.name} couldn't import this session into its new folder.`);
    if (!file || files.length !== 1 || !SID.test(sid) || file.rel !== `${sid}.json` || file.size > MAX) throw failed();
    const data = conversation(await readFile(file.from, "utf8"), sid);
    if (!data) throw failed();
    let path = file.from;
    if (await this.#export(sid).catch(() => undefined)) {
      if (!canRename) throw refuse(`${this.name} already has a copy of this session here.`);
      const copy = fresh(data);
      path += ".json";
      await writeFile(path, copy.text, { mode: 0o600, flag: "wx" });
    }
    const args = this.o.decl.import.map((s) => s === "{file}" ? path : s === "{root}" ? root : s);
    if (await this.o.command?.(args, 64 * 1024) === undefined) throw failed();
    // A successful exit alone doesn't tell us that the id MOSS will resume is there.
    const readBack = await this.#export(data.info.id).catch(() => undefined);
    if (readBack?.ids.length !== data.messages.length || data.messages.some((m, i) => readBack.ids[i] !== m.info.id)) throw failed();
    return data.info.id;
  }
}
