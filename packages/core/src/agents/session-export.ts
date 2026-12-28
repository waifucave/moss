// Agents with a session command instead of individual transcript files. The move owns the staging folder and
// removes it on either outcome. Only the agent touches its database. Output never goes to an error or the log.
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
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

type RecordId = { id: string; credentialID?: string };
type Message = RecordId | { info: RecordId; parts?: RecordId[] };
type Conversation = { info: RecordId & { location?: { directory: string }; directory?: string }; messages: Message[] };
const record = (m: Message): RecordId => "info" in m ? m.info : m;
const parts = (m: Message): RecordId[] => "info" in m ? m.parts ?? [] : [];

// The current transfer has an id on each message. Earlier exports have
// info and parts. Only the conversation goes, never account references.
function conversation(text: string | undefined, sid: string): Conversation | undefined {
  if (!text) return;
  try {
    const { info, messages } = JSON.parse(text) as Conversation;
    if (info.id !== sid || !Array.isArray(messages)) return;
    for (const m of messages) {
      const row = record(m);
      if (typeof row.id !== "string" || !row.id || !parts(m).every(p => typeof p.id === "string")) return;
      delete row.credentialID;
    }
    return { info, messages };
  } catch { /* an incomplete export */ }
  return;
}

// Back on an environment it left before, its old session and messages still exist. Give the incoming records
// fresh ids in the agent's format, preserving their order and references. Never change words or tool inputs.
function fresh(data: NonNullable<ReturnType<typeof conversation>>): { text: string; id: string } {
  const ids = new Map<string, string>();
  const add = (old: string) => {
    if (typeof old !== "string" || !/^[a-z]+_[\w-]+$/.test(old)) throw refuse("The earlier session is still here and its copy couldn't be named.");
    ids.set(old, old.slice(0, Math.max(old.indexOf("_") + 1, old.length - 12)) + randomBytes(6).toString("hex"));
  };
  add(data.info.id);
  for (const m of data.messages) {
    add(record(m).id);
    for (const p of parts(m)) add(p.id);
  }
  const remap = (obj: object) => {
    for (const [k, v] of Object.entries(obj)) if ((k === "id" || k.endsWith("ID")) && typeof v === "string" && ids.has(v)) Object.assign(obj, { [k]: ids.get(v) });
  };
  remap(data.info);
  for (const m of data.messages) {
    remap(record(m));
    for (const p of parts(m)) remap(p);
  }
  return { text: JSON.stringify(data), id: data.info.id };
}

export class ExportedSessions {
  constructor(private readonly o: SavedSessionsOptions & { decl: z.infer<typeof ExportCommands> }) {}
  get name() { return this.o.name; }
  async signedIn(): Promise<undefined> { return undefined; }

  /** Check the identity- and version-checked CLI without opening any session.
   * An earlier CLI can exist and still lack the destination folder option. */
  async checkImport(environment: string): Promise<void> {
    for (const args of [this.o.decl.import, this.o.decl.export]) {
      const command = args.slice(0, args.findIndex(arg => arg.startsWith("{")));
      const help = await this.o.command?.([...command, "--help"], 64 * 1024);
      if (!help?.includes(command.join(" ")) || args.some(arg => arg.startsWith("--") && !help.includes(arg))) {
        throw refuse(`Update ${this.name} on ${environment} before moving this session. This version can't transfer conversations to a chosen folder.`);
      }
    }
  }

  async #export(sid: string) {
    if (!SID.test(sid)) throw refuse(`${this.name} didn't give this session a usable id.`);
    const text = await this.o.command?.(this.o.decl.export.map((s) => s === "{id}" ? sid : s), MAX);
    const data = conversation(text, sid);
    if (!text || !data) throw refuse(`${this.name} couldn't export this session.`);
    return { data, stamp: createHash("sha256").update(text).digest("hex") };
  }

  async look(sid: string, _root: string, was?: string, dir?: string): Promise<SavedLook> {
    const { data, stamp } = await this.#export(sid);
    if (was !== undefined && stamp !== was) throw refuse(openElsewhere(this.name));
    if (!dir) return { files: [], stamp, exported: true };
    const text = JSON.stringify(data);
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
    const got = readBack?.data;
    const directory = got?.info.location?.directory ?? got?.info.directory;
    if ((data.info.location || data.info.directory || directory !== undefined) &&
      (typeof directory !== "string" || !isAbsolute(directory) || relative(root, directory) !== "")) throw failed();
    if (!got || got.messages.length !== data.messages.length || data.messages.some((m, i) => record(got.messages[i]!).id !== record(m).id)) throw failed();
    return data.info.id;
  }
}
