import { actorField } from "./session-level";
import { botLevel } from "../bots/level";
// The MOSS folder on the person's phone as a part of the folder tree: `home/<Phone>/…` is that folder, reached over `files.phone`
// (`phone-link.ts`). A phone only does what it is asked, inside its folder. What a computer's own holder decides for its files is
// decided here, on the computer the session runs on, by the same functions:
//
// * reads run at every level; a change goes by the level (`judgePeer`), with this environment's reviewer and the same card, and
//   a delete asks at every level below fully automatic;
// * the person's read rules hold by a file's name (`personReadDeniedByName`): a rule for any folder holds on the phone too.
//
// Files go in pieces, and one that broke off goes on where it stopped: within a call for `BREAK_MS`, and at the next call for the
// same file, since the phone keeps what arrived. Nothing lands in the folder before the whole of it is on the phone.
import { createHash, randomUUID } from "node:crypto";
import { PHONE_FILES_PIECE_BYTES, type FileStat, type Level, type PhoneFileEntry, type PhoneFilesAnswer, type PhoneFilesMethod, type TreeWas } from "@waifucave/moss-protocol";
import { levelDecision, strictestLevel, type ActionEffect } from "../contracts/approval-broker";
import { ContractError, isContractError, type Unsubscribe } from "../contracts/common";
import type { Link, LinkStream } from "../contracts/link-transport";
import { splitTreePath, type TreeChange, type TreeData } from "../contracts/tree";
import { personReadDeniedByName, type PersonReadRules } from "../fence/person-reads";
import { changedSinceRead, type Holder, type HolderCall } from "./holder";
import { askContextOf, judgePeer, withAnswer, type Answers, type AnswerAsker, type PeerReviewer } from "./judge";
import type { PhoneLink } from "./phone-link";
import { T_DATA, T_ENTRY, T_ERROR, T_START, frame, json, type Entry } from "./transfer";

/** How long a transfer goes on trying after the phone went away under it, and how often. */
const BREAK_MS = 60_000;
const AGAIN_MS = 2_000;
const LIST_AT_MOST = 20_000;
const GREP_FILE_MAX = 8 * 1024 * 1024;

export interface PhoneHolderOptions {
  link: Pick<PhoneLink, "ask">;
  /** The phone's name in the tree, now. */
  name(): string;
  /** The level of the environment this runs on. */
  level(): Level | undefined;
  now(): number;
  userHome: string;
  personReads?(): PersonReadRules | undefined;
  answers?: Answers;
  reviewer?: PeerReviewer;
  ask?: AnswerAsker;
  /** Tests shorten the waits. */
  waits?: { breakMs?: number; againMs?: number };
}

/** What is sent: every folder before what is in it, a file's bytes by its place, and for a move its removal afterwards. */
export interface TransferSource {
  entries: readonly (Entry & { mtimeMs: number })[];
  read(e: Entry, offset: number, length: number): Promise<Uint8Array>;
  letGo(): Promise<{ kept: number; stopped?: string }>;
}

const notOnAPhone = (what: string): ContractError => new ContractError("refused", `${what} isn't done on a phone`);
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
const bytesOf = (d: TreeData): Uint8Array => (d.encoding === "utf8" ? new TextEncoder().encode(d.text) : new Uint8Array(Buffer.from(d.data, "base64")));

export class PhoneHolder implements Holder {
  constructor(private readonly o: PhoneHolderOptions) {}

  /** A tree path's place in the phone's folder. */
  #rel(path: string): string {
    const parts = splitTreePath(path);
    if (parts === null || parts.area !== "home") throw new ContractError("invalid", `${path} isn't in ${this.o.name()}'s MOSS folder (home/${this.o.name()}/…)`);
    return parts.rest;
  }
  #path(rel: string): string { return rel === "" ? `home/${this.o.name()}` : `home/${this.o.name()}/${rel}`; }
  #stat(e: PhoneFileEntry): FileStat { return { path: this.#path(e.path), type: e.type, size: e.size, modifiedAt: e.modifiedAt, executable: false }; }

  #ask<M extends PhoneFilesMethod>(method: M, params: Record<string, unknown>, call: HolderCall): Promise<PhoneFilesAnswer<M>> {
    return this.o.link.ask(this.o.name(), method, params, call.signal);
  }

  /** The same while the phone is away for a moment: tried again for `BREAK_MS`, never for good. */
  async #through<T>(call: HolderCall, run: () => Promise<T>): Promise<T> {
    const until = this.o.now() + (this.o.waits?.breakMs ?? BREAK_MS);
    for (;;) {
      try { return await run(); } catch (e) {
        if (!(isContractError(e, "computer_offline") || isContractError(e, "timeout")) || this.o.now() >= until || call.signal?.aborted === true) throw e;
        await new Promise<void>((r) => setTimeout(r, this.o.waits?.againMs ?? AGAIN_MS));
      }
    }
  }

  #ruledOut(rel: string, call: HolderCall): string | undefined {
    if (call.as.kind === "user" || call.as.kind === "core") return undefined;
    let rules: PersonReadRules | undefined;
    try { rules = this.o.personReads?.(); } catch { return "the read rules could not be checked"; }
    return personReadDeniedByName(rel, rules, this.o.userHome);
  }
  #mayRead(rel: string, call: HolderCall): void {
    const rule = this.#ruledOut(rel, call);
    if (rule !== undefined) throw new ContractError("fenced", `${this.#path(rel)} is ruled out by a read rule the person set (${rule}), which holds for every bot in every environment. Don't look for another way to it: if it matters, tell the person it was refused by their rule.`);
  }

  /** A change by the level, with the reviewer and the card a computer's holder would use, then `run`. */
  async judged<T>(call: HolderCall, change: TreeChange, effect: ActionEffect, run: () => Promise<T>): Promise<T> {
    if (call.as.kind === "user" || call.as.kind === "core" || call.as.kind === "plugin" || call.approved === true) return run();
    if (call.level === undefined) throw new ContractError("invalid", "a change on a phone says its level");
    const computer = this.o.name(), raw = this.o.level();
    const own = actorField(call.as).actor === "bot" ? botLevel(raw) : raw;
    const level = strictestLevel(own === undefined ? [call.level] : [own, call.level])!;
    if (levelDecision(level, effect) === "deny") throw new ContractError("refused", `nothing on ${computer} can be changed at this level (${level})`);
    await withAnswer(call.answer === undefined ? this.o.ask : undefined, askContextOf(call), (answer) => judgePeer({
      computer, ownLevel: own, callLevel: call.level!, effect, method: change.method, params: change.params, as: call.as, now: this.o.now(),
      ...(this.o.answers === undefined ? {} : { answers: this.o.answers }), ...(this.o.reviewer === undefined ? {} : { reviewer: this.o.reviewer }),
      ...((answer ?? call.answer) === undefined ? {} : { answer: (answer ?? call.answer)! }),
    }));
    return run();
  }

  async stat(path: string, call: HolderCall): Promise<FileStat | null> {
    const rel = this.#rel(path);
    this.#mayRead(rel, call);
    const { entry } = await this.#ask("files.stat", { path: rel }, call);
    return entry === null ? null : this.#stat(entry);
  }

  async read(path: string, call: HolderCall & { encoding?: "utf8" | "base64"; offset?: number; length?: number }): Promise<TreeData> {
    const rel = this.#rel(path);
    this.#mayRead(rel, call);
    const { entry } = await this.#ask("files.stat", { path: rel }, call);
    if (entry === null) throw new ContractError("not_found", `${path} doesn't exist`);
    if (entry.type !== "file") throw new ContractError("invalid", `${path} isn't a file`);
    const from = call.offset ?? 0;
    const bytes = await this.#bytes(rel, from, Math.max(0, Math.min(call.length ?? Infinity, entry.size - from)), call);
    if (call.encoding === "base64") return { encoding: "base64", data: b64(bytes) };
    if (bytes.includes(0)) throw new ContractError("invalid", `${path} is not a text file (${entry.size} bytes)`);
    return { encoding: "utf8", text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) };
  }

  async #bytes(rel: string, from: number, length: number, call: HolderCall): Promise<Uint8Array> {
    const pieces: Buffer[] = [];
    let got = 0;
    while (got < length) {
      const want = Math.min(PHONE_FILES_PIECE_BYTES, length - got);
      const { data } = await this.#through(call, () => this.#ask("files.read", { path: rel, offset: from + got, length: want }, call));
      const piece = Buffer.from(data, "base64");
      if (piece.length > want) throw new ContractError("failed", `${this.o.name()} sent more of ${this.#path(rel)} than was asked for`);
      if (piece.length === 0) break; // it got shorter meanwhile: what came is what there is
      pieces.push(piece);
      got += piece.length;
    }
    return new Uint8Array(Buffer.concat(pieces));
  }

  async write(path: string, data: TreeData, call: HolderCall & { was?: TreeWas }): Promise<void> {
    const rel = this.#rel(path);
    if (rel === "") throw new ContractError("invalid", `${path} is the folder itself`);
    const bytes = bytesOf(data);
    await this.judged(call, { method: "tree.write", params: { path, data } }, "edit", async () => {
      const upload = randomUUID();
      await this.#upload(upload, bytes.length, async (at, n) => bytes.subarray(at, at + n), call);
      if (call.was !== undefined && !(await this.#isStill(rel, call.was, call))) throw changedSinceRead(path);
      await this.#through(call, () => this.#ask("files.commit", { upload, path: rel, size: bytes.length, replace: true }, call));
    });
  }

  /** Whether a file is what `was` says was there, asked right before it is replaced. */
  async #isStill(rel: string, was: TreeWas, call: HolderCall): Promise<boolean> {
    const { entry } = await this.#through(call, () => this.#ask("files.stat", { path: rel }, call));
    if (entry === null || was.absent === true) return entry === null && was.absent === true;
    if ((was.size !== undefined && was.size !== entry.size) || (was.modifiedAt !== undefined && was.modifiedAt !== entry.modifiedAt)) return false;
    return was.sha256 === undefined || createHash("sha256").update(await this.#bytes(rel, 0, entry.size, call)).digest("hex") === was.sha256;
  }

  /** The bytes to the phone, from where an earlier try stopped. */
  async #upload(upload: string, size: number, read: (at: number, n: number) => Promise<Uint8Array>, call: HolderCall): Promise<void> {
    let have = (await this.#through(call, () => this.#ask("files.upload", { upload, offset: 0, data: "" }, call))).have;
    if (have > size) throw new ContractError("conflict", `${this.o.name()} holds another file under this upload; try again`);
    while (have < size) {
      if (call.signal?.aborted === true) throw new ContractError("cancelled", "the transfer was stopped");
      const piece = await read(have, Math.min(PHONE_FILES_PIECE_BYTES, size - have));
      if (piece.length === 0) throw new ContractError("conflict", "a file got shorter while it was being sent");
      const at = have;
      // Sent again after a break, the phone says what it has: a piece that had arrived is not written twice.
      have = (await this.#through(call, () => this.#ask("files.upload", { upload, offset: at, data: b64(piece) }, call))).have;
      if (have <= at) throw new ContractError("failed", `${this.o.name()} didn't take the next piece of the file. Try the transfer again.`);
      if (have > size) throw new ContractError("failed", `${this.o.name()} has more of a file than was sent`);
    }
  }

  async mkdir(path: string, call: HolderCall): Promise<void> {
    const rel = this.#rel(path);
    await this.judged(call, { method: "tree.mkdir", params: { path } }, "edit", () => this.#ask("files.mkdir", { path: rel }, call));
  }

  async list(path: string, call: HolderCall): Promise<FileStat[]> {
    const rel = this.#rel(path);
    this.#mayRead(rel, call);
    const { entries, cut } = await this.#entries(rel, call);
    if (cut) throw new ContractError("invalid", `${path} holds more than ${LIST_AT_MOST} entries; take its folders one by one`);
    return entries.filter((e) => this.#ruledOut(e.path, call) === undefined).map((e) => this.#stat(e));
  }

  async #entries(rel: string, call: HolderCall): Promise<{ entries: PhoneFileEntry[]; cut: boolean }> {
    const out: PhoneFileEntry[] = [];
    for (let after: string | undefined; ;) {
      const page: PhoneFilesAnswer<"files.list"> = await this.#through(call, () => this.#ask("files.list", { path: rel, ...(after === undefined ? {} : { after }) }, call));
      const room = LIST_AT_MOST - out.length;
      out.push(...page.entries.slice(0, room));
      const last = page.entries.at(-1);
      if (page.entries.length > room || !page.more || out.length === LIST_AT_MOST) return { entries: out, cut: page.more || page.entries.length > room };
      const next = last?.path.slice(last.path.lastIndexOf("/") + 1);
      if (!next || next === after) throw new ContractError("failed", `${this.o.name()} didn't send the next page of ${this.#path(rel)}`);
      after = next;
    }
  }

  /** Everything under a folder, each folder before what is in it. */
  async #under(rel: string, call: HolderCall): Promise<{ entries: PhoneFileEntry[]; cut: boolean }> {
    const out: PhoneFileEntry[] = [];
    const visit = async (at: string): Promise<boolean> => {
      const { entries, cut } = await this.#entries(at, call);
      for (const e of entries) {
        if (out.length >= LIST_AT_MOST) return false;
        out.push(e);
        if (e.type === "dir" && !(await visit(e.path))) return false;
      }
      return !cut;
    };
    const whole = await visit(rel);
    return { entries: out, cut: !whole };
  }

  async remove(path: string, call: HolderCall & { recursive?: boolean }): Promise<void> {
    const rel = this.#rel(path);
    if (rel === "") throw new ContractError("refused", `${path} is the MOSS folder itself; name what is in it`);
    const { entry } = await this.#ask("files.stat", { path: rel }, call);
    if (entry === null) throw new ContractError("not_found", `${path} doesn't exist`);
    if (entry.type === "dir" && call.recursive !== true && (await this.#entries(rel, call)).entries.length > 0) throw new ContractError("invalid", `${path} is a folder with files in it`);
    await this.judged(call, { method: "tree.remove", params: { path, ...(call.recursive === true ? { recursive: true } : {}) } }, "delete", () => this.#ask("files.remove", { path: rel }, call));
  }

  async move(from: string, to: string, call: HolderCall & { replace?: boolean }): Promise<void> {
    const a = this.#rel(from), b = this.#rel(to);
    if (a === "" || b === "") throw new ContractError("refused", "the MOSS folder itself stays where it is");
    await this.#allReadable(a, call);
    await this.judged(call, { method: "tree.move", params: { from, to } }, "move", () => this.#ask("files.move", { from: a, to: b }, call));
  }

  /** A move or a copy carries a file to another name or place: refused whole when a rule names one in it. */
  async #allReadable(rel: string, call: HolderCall): Promise<PhoneFileEntry[]> {
    this.#mayRead(rel, call);
    const { entry } = await this.#ask("files.stat", { path: rel }, call);
    if (entry === null) throw new ContractError("not_found", `${this.#path(rel)} doesn't exist`);
    if (entry.type !== "dir") return [entry];
    const { entries, cut } = await this.#under(rel, call);
    if (cut) throw new ContractError("invalid", `${this.#path(rel)} holds more than ${LIST_AT_MOST} entries; take its folders one by one`);
    for (const e of entries) this.#mayRead(e.path, call);
    return [entry, ...entries];
  }

  async glob(pattern: string, call: HolderCall & { cwd: string; limit?: number }): Promise<{ paths: string[]; truncated: boolean }> {
    if (pattern.includes("\0") || pattern.split("/").includes("..") || pattern.startsWith("/")) throw new ContractError("invalid", "a glob stays inside its folder");
    const { files, cut } = await this.#files(call.cwd, pattern, call);
    const limit = call.limit ?? 100_000;
    const paths = files.map((e) => this.#path(e.path)).sort();
    return { paths: paths.slice(0, limit), truncated: cut || paths.length > limit };
  }

  async #files(cwd: string, pattern: string, call: HolderCall): Promise<{ files: PhoneFileEntry[]; cut: boolean }> {
    const root = this.#rel(cwd), glob = new Bun.Glob(pattern);
    this.#mayRead(root, call);
    const { entries, cut } = await this.#under(root, call);
    const below = root === "" ? 0 : root.length + 1;
    return { files: entries.filter((e) => e.type === "file" && glob.match(e.path.slice(below)) && this.#ruledOut(e.path, call) === undefined), cut };
  }

  async grep(pattern: string, call: HolderCall & { cwd: string; glob?: string; ignoreCase?: boolean; limit?: number }): Promise<{ matches: { path: string; line: number; text: string }[]; truncated: boolean }> {
    let re: RegExp;
    try { re = new RegExp(pattern, call.ignoreCase === true ? "i" : ""); } catch { throw new ContractError("invalid", "the pattern isn't a regular expression"); }
    const rel = this.#rel(call.cwd);
    this.#mayRead(rel, call);
    const { entry } = await this.#ask("files.stat", { path: rel }, call);
    if (entry === null) throw new ContractError("not_found", `${call.cwd} doesn't exist`);
    const { files, cut } = entry.type === "dir" ? await this.#files(call.cwd, call.glob ?? "**/*", call) : { files: [entry], cut: false };
    const matches: { path: string; line: number; text: string }[] = [], limit = call.limit ?? 100_000;
    for (const f of files) {
      if (f.size > GREP_FILE_MAX) continue;
      const bytes = await this.#bytes(f.path, 0, f.size, call);
      if (bytes.subarray(0, 8192).includes(0)) continue;
      for (const [i, line] of new TextDecoder().decode(bytes).split("\n").entries()) {
        const text = line.replace(/\r$/, "");
        if (!re.test(text)) continue;
        if (matches.length >= limit) return { matches, truncated: true };
        matches.push({ path: this.#path(f.path), line: i + 1, text: text.slice(0, 4000) });
      }
    }
    return { matches, truncated: cut };
  }

  // ---- transfers ----------------------------------------------------------------------------------------------------

  /** What a transfer takes from the phone. */
  async source(from: string, call: HolderCall): Promise<TransferSource> {
    const root = this.#rel(from);
    const all = (await this.#allReadable(root, call)).filter((e) => e.type !== "other");
    const relOf = (e: PhoneFileEntry): string => (e.path === root ? "" : root === "" ? e.path : e.path.slice(root.length + 1));
    const entries = all.map((e) => ({ kind: e.type === "dir" ? "dir" as const : "file" as const, rel: relOf(e), mode: e.type === "dir" ? 0o755 : 0o644, mtimeMs: e.modifiedAt, ...(e.type === "file" ? { size: e.size } : {}) }));
    const at = (e: Entry): string => (e.rel === "" ? root : root === "" ? e.rel : `${root}/${e.rel}`);
    return {
      entries,
      read: async (e, offset, length) => {
        const { data, size } = await this.#through(call, () => this.#ask("files.read", { path: at(e), offset, length: Math.min(length, PHONE_FILES_PIECE_BYTES) }, call));
        if (size !== e.size) throw new ContractError("conflict", `${this.#path(at(e))} changed while it was being sent`);
        return new Uint8Array(Buffer.from(data, "base64"));
      },
      // Only what is unchanged since goes, each file by itself, then the folders left empty.
      letGo: async () => {
        let kept = 0;
        for (const e of entries.filter((x) => x.kind === "file")) {
          const { entry } = await this.#ask("files.stat", { path: at(e) }, call);
          if (entry === null) continue;
          if (entry.size !== e.size || entry.modifiedAt !== e.mtimeMs) { kept++; continue; }
          await this.#ask("files.remove", { path: at(e) }, call).catch(() => { kept++; });
        }
        for (const e of entries.filter((x) => x.kind === "dir" && at(x) !== "").reverse()) {
          if ((await this.#entries(at(e), call)).entries.length > 0) { kept++; continue; }
          await this.#ask("files.remove", { path: at(e) }, call).catch(() => { kept++; });
        }
        return { kept };
      },
    };
  }

  /** What stands for the link to a computer that sends (`TransferOptions.sourceOf`): this folder's files in the same frames. */
  sendingLink(call: HolderCall): Pick<Link, "openStream" | "request"> {
    let sent: TransferSource | undefined;
    return {
      openStream: (label, priority, meta) => {
        const data = new Set<(b: Uint8Array) => void>(), end = new Set<(e?: Error) => void>();
        let over = false;
        const finish = (e?: Error) => { if (over) return; over = true; for (const fn of end) fn(e); };
        const say = (b: Uint8Array) => { if (!over) for (const fn of data) fn(b); };
        void (async () => {
          try {
            const source = await this.source((meta as { from: string }).from, call);
            sent = source;
            say(frame(T_START, json({ sendId: randomUUID() })));
            for (const { mtimeMs: _m, ...e } of source.entries) {
              if (over) return;
              say(frame(T_ENTRY, json(e)));
              for (let at = 0; e.kind === "file" && at < (e.size ?? 0) && !over;) {
                const piece = await source.read(e, at, PHONE_FILES_PIECE_BYTES);
                if (piece.length === 0) throw new ContractError("conflict", `${e.rel || "the file"} got shorter while it was being sent`);
                say(frame(T_DATA, piece));
                at += piece.length;
              }
            }
          } catch (e) {
            say(frame(T_ERROR, json((e instanceof ContractError ? e : new ContractError("failed", e instanceof Error ? e.message : String(e))).toJSON())));
          }
          finish();
        })();
        const stream: LinkStream = {
          id: "phone", label, priority, write: async () => {}, end: () => finish(), abort: (why) => finish(new ContractError("closed", why ?? "stopped")),
          onData: (fn) => { data.add(fn); return () => data.delete(fn); }, onEnd: (fn) => { end.add(fn); return () => end.delete(fn); },
        };
        return stream;
      },
      request: async <R,>() => (await (sent?.letGo() ?? Promise.resolve({ kept: 0 }))) as R,
    };
  }

  /** A transfer into the phone's folder: every file is whole on the phone before the first one is put in its place. */
  async receive(source: TransferSource, to: string, from: string, move: boolean, call: HolderCall): Promise<{ files: number; bytes: number; kept: number; stopped?: string }> {
    const root = this.#rel(to);
    if (root === "") throw new ContractError("conflict", `${to} already exists`);
    if ((await this.#ask("files.stat", { path: root }, call)).entry !== null) throw new ContractError("conflict", `${to} already exists`);
    const at = (rel: string): string => (rel === "" ? root : `${root}/${rel}`);
    if (source.entries.some((e) => e.kind === "link")) throw new ContractError("invalid", `${from} holds a link, which a phone's folder doesn't keep`);
    const files = source.entries.filter((e) => e.kind === "file");
    const uploads = new Map<string, string>();
    for (const e of files) {
      // The same file to the same place goes on where an earlier try stopped.
      const upload = createHash("sha256").update(JSON.stringify([from, to, e.rel, e.size ?? 0, e.mtimeMs])).digest("hex").slice(0, 40);
      await this.#upload(upload, e.size ?? 0, (offset, n) => source.read(e, offset, n), call);
      uploads.set(e.rel, upload);
    }
    let bytes = 0;
    for (const e of source.entries) {
      if (e.kind === "dir") await this.#through(call, () => this.#ask("files.mkdir", { path: at(e.rel) }, call));
      else {
        await this.#ask("files.commit", { upload: uploads.get(e.rel)!, path: at(e.rel), size: e.size ?? 0, replace: false }, call);
        bytes += e.size ?? 0;
      }
    }
    const gone = move ? await source.letGo() : { kept: 0 };
    return { files: files.length, bytes, ...gone };
  }

  // ---- what a phone's folder has no use for -------------------------------------------------------------------------

  writeAt(): Promise<never> { return Promise.reject(notOnAPhone("a mount's write")); }
  create(): Promise<never> { return Promise.reject(notOnAPhone("a mount's file")); }
  walk(): Promise<never> { return Promise.reject(notOnAPhone("a mount's read")); }
  setattr(): Promise<never> { return Promise.reject(notOnAPhone("changing a file's attributes")); }
  readlink(): Promise<never> { return Promise.reject(notOnAPhone("reading a link")); }
  symlink(): Promise<never> { return Promise.reject(notOnAPhone("making a link")); }
  watch(): Promise<Unsubscribe> { return Promise.reject(notOnAPhone("watching a folder")); }
}

/** A copy from another of the person's computers, read over its link as its files always are. */
export async function sourceThere(holder: Holder, from: string, call: HolderCall): Promise<TransferSource> {
  const first = await holder.stat(from, call);
  if (first === null) throw new ContractError("not_found", `${from} doesn't exist`);
  const entries: (Entry & { mtimeMs: number })[] = [];
  const visit = async (st: FileStat, rel: string): Promise<void> => {
    if (st.type !== "dir" && st.type !== "file") throw new ContractError("invalid", `${st.path} isn't a file or a folder`);
    if (entries.length >= LIST_AT_MOST) throw new ContractError("invalid", `${from} holds more than ${LIST_AT_MOST} entries; take its folders one by one`);
    entries.push({ kind: st.type, rel, mode: 0o644, mtimeMs: st.modifiedAt, ...(st.type === "file" ? { size: st.size } : {}) });
    if (st.type === "dir") for (const c of await holder.list(st.path, call)) { const name = c.path.slice(c.path.lastIndexOf("/") + 1); await visit(c, rel === "" ? name : `${rel}/${name}`); }
  };
  await visit(first, "");
  return {
    entries,
    read: async (e, offset, length) => bytesOf(await holder.read(e.rel === "" ? from : `${from}/${e.rel}`, { ...call, encoding: "base64", offset, length })),
    letGo: () => Promise.reject(notOnAPhone("taking a file away from another environment")),
  };
}
