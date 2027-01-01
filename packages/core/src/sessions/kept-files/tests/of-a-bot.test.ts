// What is sent to a bot, and what a bot sends, with the real fence over a real bot's folders: a session may send what it may read, and what is closed
// to it stays closed. Two environments with a home each.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { holdFile, placeHeld } from "../../../computers/held-files";
import { ContractError } from "../../../contracts/common";
import { MossFence } from "../../../fence/fence";
import { personReadRules } from "../../../fence/person-reads";
import { SECRET_FILE_SEGMENTS } from "../../../secrets/secret-files";
import { sessionLogPath } from "../../ids";
import { replyFilesDepsFor, replyRefusal, type ReplyFilesWiring } from "../../reply-files-deps";
import { fileIdsIn, withFileIds } from "../../file-by-id";
import { sendFileTool } from "../../send-file-tool";
import { KeptFiles } from "../index";
import { bringUnmade } from "../unmade";

const roots: string[] = [], close: (() => unknown)[] = [];
afterEach(async () => { for (const c of close.splice(0)) await c(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function world(free = 1e13) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-of-a-bot-")));
  roots.push(root);
  const engines = new Map<string, KeptFiles>();
  const env = (self: string) => {
    const userHome = join(root, self), mossHome = join(userHome, ".moss");
    mkdirSync(mossHome, { recursive: true });
    const kept = new KeptFiles({
      home: mossHome, self: () => self, now: () => Date.now(), main: () => "Studio", others: () => ["Studio", "Laptop"].filter((c) => c !== self), up: () => true, out: undefined, free: async () => free, waits: { soonMs: 30, laterMs: 30 },
      ask: async (c, call, params) => { const e = engines.get(c); if (e === undefined) throw new ContractError("offline", "no link"); return e.answer(self, call, structuredClone(params)); },
    });
    engines.set(self, kept);
    close.push(() => kept.close());
    const w: ReplyFilesWiring = {
      tree: { toTreePath: () => undefined, toDiskPath: () => undefined, resolve: () => { throw new Error("no tree"); }, stat: async () => null, readPart: () => Promise.reject(new Error("no tree")) } as never,
      fence: new MossFence({ home: userHome, mossHome, temp: join(userHome, "tmp") }), mossHome, userHome, self, kept: () => kept,
      personReads: () => personReadRules({ user: ["Read(~/private/**)"], userHome, sdkHome: join(mossHome, "sdk") }),
    };
    const file = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); const t = new Date(Date.now() - 5_000); utimesSync(path, t, t); return path; };
    return { self, userHome, mossHome, kept, w, file };
  };
  return { studio: env("Studio"), laptop: env("Laptop") };
}
type Env = ReturnType<typeof world>["studio"];
const LUNA: Caller = { kind: "session", sessionId: "s_luna", sessionKind: "bot", bot: "luna" }, CODING: Caller = { kind: "session", sessionId: "s_code", sessionKind: "coding" };
const attach = (e: Env, path: string) => replyFilesDepsFor(e.w, LUNA, "luna").attach!(path)!;
const textOn = async (e: Env, id: string) => { const f = await e.kept.where(id); return "file" in f ? Buffer.from(await e.kept.piece(f, 0, 1_000)).toString() : f; };
const send = async (e: Env, caller: Caller, bot: string | undefined, path: string) => {
  const files: unknown[] = [];
  const r = await sendFileTool({ checks: replyFilesDepsFor(e.w, caller, bot), resolve: async (given) => ({ place: { path: given }, picture: false }), record: (f) => { files.push(...f); return true; } }).run({ files: [path] });
  return { isError: r.isError, text: r.text, id: (files[0] as { file?: string } | undefined)?.file };
};

test("a file the person sends to a bot lies in the bot's work folder: the library has it, and it opens on another environment", async () => {
  const { studio, laptop } = world(), path = studio.file(join(studio.mossHome, "scratch", "luna", "attachments", "phone-1", "plan.txt"), "tomatoes");
  const id = attach(studio, path);
  expect([await textOn(studio, id), await textOn(laptop, id)]).toEqual(["tomatoes", "tomatoes"]);
  expect((await studio.kept.list()).files.map((f) => [f.name, f.by, f.bot])).toEqual([["plan.txt", "person", "luna"]]);
});

test("a file the bot made in its work folder is sent, and opens on another environment", async () => {
  const { studio, laptop } = world(), path = studio.file(join(studio.mossHome, "scratch", "luna", "report.txt"), "the report");
  const sent = await send(studio, LUNA, "luna", path);
  expect(sent).toMatchObject({ isError: false, text: `Shown to the person: ${path} (${sent.id}).` });
  expect(await textOn(laptop, sent.id!)).toBe("the report");
});

test("a secret, a guarded file and one under the person's read rule are refused, to a bot and to a coding session, and nothing of them is kept", async () => {
  const { studio } = world(), at = (...p: string[]) => studio.file(join(studio.mossHome, ...p), "x");
  const secret = at(...SECRET_FILE_SEGMENTS[0]!), signIn = at("credentials", "one.json"), guarded = at("run", "app.token"), private_ = studio.file(join(studio.userHome, "private", "diary.txt"), "x");
  const why = (caller: Caller, bot: string | undefined, path: string) => replyRefusal(studio.w, caller, bot, path);
  const rule = "that file is one the person's read rules keep this session from reading", engine = "that file is one of the engine's own guarded places", closed = "that file is one this session may not read";
  expect([await why(LUNA, "luna", private_), await why(LUNA, "luna", guarded), await why(LUNA, "luna", secret), await why(LUNA, "luna", signIn)]).toEqual([rule, engine, closed, closed]);
  expect([await why(CODING, undefined, private_), await why(CODING, undefined, guarded)]).toEqual([rule, engine]);
  for (const path of [secret, signIn, guarded, private_]) {
    expect([path, (await send(studio, LUNA, "luna", path)).isError, await studio.kept.where(attach(studio, path))]).toEqual([path, true, { none: true }]);
  }
  for (const path of [guarded, private_]) expect([path, (await send(studio, CODING, undefined, path)).isError]).toEqual([path, true]);
  expect((await studio.kept.list()).files).toEqual([]);
});

test("one that was sent to a bot and never kept comes in at a later start under its id, while it is what was sent", async () => {
  const { studio, laptop } = world(), folder = join(studio.mossHome, "scratch", "luna", "attachments", "phone-1");
  const path = studio.file(join(folder, "old.txt"), "sent before"), changed = studio.file(join(folder, "changed.txt"), "before"), deleted = studio.file(join(folder, "deleted.txt"), "gone");
  const [a, b, c, d] = ["a", "b", "c", "d"].map((x) => `file_${x.repeat(32)}`) as [string, string, string, string];
  const log = sessionLogPath(studio.mossHome, "luna", "s_luna");
  mkdirSync(dirname(log), { recursive: true });
  const said = (files: { path: string; file: string }[]) => appendFileSync(log, `${JSON.stringify({ seq: 1, ts: Date.now() - 1_000, type: "input", input: { from: "user", text: "[File #1]", files: files.map((f, i) => ({ n: i + 1, ...f })) } })}\n`);
  said([{ path, file: a }, { path: changed, file: b }]);
  said([{ path: deleted, file: c }, { path: join(folder, "missing.txt"), file: d }]);
  writeFileSync(changed, "written over since");
  await studio.kept.remove([c]);
  const again = () => bringUnmade({ kept: studio.kept, now: Date.now, sessions: [{ id: "s_luna", bot: "luna", log, refused: (real) => replyRefusal(studio.w, LUNA, "luna", real), local: () => undefined }] });
  expect(await again()).toBe(1);
  expect([await textOn(laptop, a), await textOn(laptop, b), await textOn(laptop, c), await textOn(laptop, d)]).toEqual(["sent before", { none: true }, { gone: true }, { none: true }]);
  // The next start finds nothing to do.
  expect([await again(), (await studio.kept.list()).files.length, readFileSync(path, "utf8")]).toEqual([0, 1, "sent before"]);
});

test("a picture that waits for room is sent by its id, and again by the same id once it was moved, whether or not the library had room", async () => {
  for (const free of [1e13, 0]) {
    const { studio: e } = world(free), out = join(e.mossHome, "outputs", "s_luna");
    const held = await holdFile(e.file(join(e.mossHome, "run", "plugin-tmp", "moss", "x.png"), "the picture"), "s_luna", "c-0-boat.png");
    const line = withFileIds(`A file was made but couldn't be put in the outputs folder: it couldn't be moved (ENOSPC). It is kept at ${held}, and is moved to the outputs folder once there is room. Don't make it again.`);
    const ids = fileIdsIn(line), id = ids[0]!;
    expect([ids.length, withFileIds(line)]).toEqual([1, line]);
    const records: { type: string; ts: number; event: { type: string; [k: string]: unknown } }[] = [{ type: "driver", ts: Date.now(), event: { type: "tool_result", output: line } }];
    const checks = replyFilesDepsFor({ ...e.w, records: () => records }, LUNA, "luna"), opened: string[] = [];
    const tool = sendFileTool({ checks, resolve: async (path) => { opened.push(path); return { place: { path }, picture: true }; }, record: (files) => { records.push({ type: "driver", ts: Date.now(), event: { type: "reply_files", files } }); return true; } });
    const sent = async () => { const r = await tool.run({ files: [id] }); return [r.isError, r.text.includes("Shown to the person: ")]; };
    expect(await sent()).toEqual([false, true]);
    expect(opened).toEqual([held]);
    expect(await placeHeld(e.mossHome)).toBe(1);
    expect(await sent()).toEqual([false, true]);
    // The library has it from the first time on, or it is read where it was moved to.
    expect(opened.slice(1)).toEqual(free === 0 ? [join(out, "c-0-boat.png")] : []);
    expect(readFileSync(join(out, "c-0-boat.png"), "utf8")).toBe("the picture");
  }
});

test("a picture that waits is its own session's alone, and the person's read rules hold for it", async () => {
  const { studio: e } = world(), made = () => e.file(join(e.mossHome, "run", "plugin-tmp", "moss", "x.png"), "x");
  const mine = await holdFile(made(), "s_luna", "a.png"), other = await holdFile(made(), "s_other", "a.png"), beside = made();
  const why = (path: string, w = e.w) => replyRefusal(w, LUNA, "luna", path), engine = "that file is one of the engine's own guarded places";
  expect([await why(mine), await why(other), await why(beside)]).toEqual([undefined, engine, engine]);
  const ruled = { ...e.w, personReads: () => personReadRules({ user: ["Read(~/.moss/run/plugin-tmp/**)"], userHome: e.userHome, sdkHome: join(e.mossHome, "sdk") }) };
  expect(await why(mine, ruled)).toBe("that file is one the person's read rules keep this session from reading");
});
