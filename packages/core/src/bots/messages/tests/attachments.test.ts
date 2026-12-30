// Files a bot attaches by the library's id: uploaded, sent, sent again, sent on; and a path given all the same. A bot side on the real driver, its library and
// its checks real, the model played by the test.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ReplyFilesEvent, type ReplyFile } from "@waifucave/moss-protocol";
import { ContractError } from "../../../contracts/common";
import { MossFence } from "../../../fence/fence";
import { getFileTool, givenTo } from "../../../sessions/get-file-tool";
import { KeptFiles } from "../../../sessions/kept-files";
import { findFile, openNamed, pieceOf, type NamedFilesDeps } from "../../../sessions/named-files";
import { replyFilesDepsFor } from "../../../sessions/reply-files-deps";
import { tempDir } from "../../tests/fixtures";
import { LUNA, talk, until, type Talk } from "./scripted";

const close: (() => unknown)[] = [];
afterEach(async () => { for (const c of close.splice(0).reverse()) await c(); });
const ID = /file_[0-9a-f]{32}/, IDS = /file_[0-9a-f]{32}/g;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==", "base64");

/** Luna on `self`; `Studio` is the main environment, with a library of its own when that is another. */
async function world(self: "Studio" | "Laptop" = "Studio", o: { free?: number; private?: true; plugin?: string } = {}) {
  const root = realpathSync.native(tempDir("attach-")), userHome = join(root, self), mossHome = join(userHome, ".moss"), off = new Set<string>(), engines = new Map<string, KeptFiles>();
  mkdirSync(mossHome, { recursive: true });
  const library = (name: string, home: string) => {
    const kept = new KeptFiles({
      home, self: () => name, now: () => Date.now(), main: () => "Studio", others: () => ["Studio", "Laptop"].filter((c) => c !== name), up: (c) => engines.has(c) && !off.has(c) && !off.has(name), out: undefined, free: async () => o.free ?? 1e13, waits: { soonMs: 30, laterMs: 30 },
      ask: async (c, call, params) => { if (off.has(c)) throw new ContractError("offline", "no link"); return engines.get(c)!.answer(name, call, structuredClone(params)); },
    });
    engines.set(name, kept);
    close.push(() => kept.close());
    return kept;
  };
  let kept = library(self, mossHome);
  const studio = self === "Studio" ? kept : library("Studio", join(root, "Studio", ".moss"));
  let t!: Talk;
  const wiring = {
    tree: { toTreePath: (_c: string, p: string) => (p.startsWith(`${userHome}/`) ? `home/${self}${p.slice(userHome.length)}` : undefined), toDiskPath: () => undefined, resolve: () => { throw new Error("no tree"); }, stat: async () => null, readPart: () => Promise.reject(new Error("no tree")) } as never,
    fence: new MossFence({ home: userHome, mossHome, temp: join(userHome, "tmp") }), mossHome, userHome, self, personReads: () => undefined, out: undefined,
    records: () => t.side.host.history(LUNA), kept: () => (o.private === true ? undefined : kept),
  };
  const tree = { directory: { self: () => self, list: () => [], get: () => undefined } as never, resolve: () => { throw new Error("unused"); }, names: () => [self] };
  const server = { server: "draw", plugin: "acme", tools: [{ name: "picture", inputSchema: { type: "object" }, load: "preload" }], computers: [self], reachable: true };
  const mcp = { servers: () => [server], runner: { run: async () => ({ result: { content: [{ type: "text", text: `Saved an image to ${o.plugin}` }] }, computer: self }) } } as never;
  const opened = (before?: Talk) => talk({ ...(before === undefined ? {} : { home: before.home, clock: before.clock }), deps: {
    tree, ...(o.plugin === undefined ? {} : { mcp }), replyFiles: (ctx) => replyFilesDepsFor(wiring, ctx.caller, ctx.botId), recordReplyFiles: (id, f, caption, sent) => t.side.host.recordReplyFiles(id, f, caption, sent),
  }, side: { replyFiles: (m) => replyFilesDepsFor(wiring, { kind: "session", sessionId: m.id, sessionKind: m.kind, ...(m.bot === undefined ? {} : { bot: m.bot }) }, m.bot) } });
  t = await opened();
  close.push(() => t.close());
  const file = (path: string, bytes: string | Buffer) => { const p = path.startsWith("/") ? path : join(userHome, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, bytes); const at = new Date(t.clock.now() - 5_000); utimesSync(p, at, at); return p; };
  const named: NamedFilesDeps = { history: (id) => t.side.host.history(id) as never, mossHome, userHome, computer: self, kept: () => kept, out: undefined, open: async () => {}, session: () => ({ computer: self }), ask: () => Promise.reject(new ContractError("computer_offline", "off")) };
  const files = () => t.page().filter((e) => e.type === "reply_files") as unknown as { seq: number; files: ReplyFile[]; caption?: string }[];
  /** What the person gets when they open a card. */
  const opens = async (seq: number, n = 1) => { const name = { seq, n }, f = await findFile(named, LUNA, name); return f === undefined ? undefined : { from: "path" in f ? f.path : "the library", text: (await pieceOf(named, LUNA, name, f, 0, 1_000)).toString() }; };
  /** One turn in which the bot does `run`. */
  const turn = async (run: () => Promise<void>, text = "go on") => { const n = t.ended(), seen = t.model.seen.length; await t.tell(text); await until("the bot to have it", () => t.model.seen.length > seen); await run(); t.model.ends(); await t.turnOver(n + 1); };
  const upload = async (...paths: string[]) => await t.model.call("UploadFiles", { paths });
  const send = async (input: Record<string, unknown>) => await t.model.call("MessagePerson", input);
  /** The bot has a plugin's tool draw a picture; what the tool said. */
  const draw = async (): Promise<string> => {
    const plugin = (t.model.options.mcpServers!["draw"] as { instance: { callTool(n: string, a: unknown, x?: unknown): Promise<{ content: { text: string }[] }> } }).instance;
    const said = (await plugin.callTool("picture", {}, {})).content[0]!.text;
    t.model.frame({ type: "assistant", message: { id: crypto.randomUUID(), role: "assistant", model: "m", content: [{ type: "tool_use", id: "draw_1", name: "mcp__draw__picture", input: {} }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } } });
    t.model.frame({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "draw_1", content: said, is_error: false }] } });
    await until("its record", () => JSON.stringify(t.side.host.history(LUNA)).includes("drawn.png"));
    return said;
  };
  /** The engine ends and starts again: the conversation and the library are read from the disk. */
  const restart = async () => { await t.close(); kept.close(); kept = library(self, mossHome); t = await opened(t); };
  return { get t() { return t; }, get kept() { return kept; }, restart, draw, named, studio, off, userHome, mossHome, file, files, opens, turn, upload, send };
}

describe("UploadFiles", () => {
  test("one path or several, an id for each, and why where there is none; the person is shown nothing", async () => {
    const w = await world(), plan = w.file("plan.pdf", "%PDF"), sheet = w.file("costs.csv", "a,b"), closed = w.file(join(w.mossHome, "run", "app.token"), "x");
    await w.turn(async () => {
      expect((await w.upload(plan)).text).toMatch(/^file_[0-9a-f]{32} · plan\.pdf · document · 4 bytes$/);
      const r = await w.upload(sheet, join(w.userHome, "gone.pdf"), w.userHome, closed), lines = r.text.split("\n");
      expect(r.isError).toBe(false);
      expect(lines[0]).toMatch(/^file_\w+ · costs\.csv · sheet · 3 bytes$/);
      expect(lines.slice(1)).toEqual([`Not uploaded: ${w.userHome}/gone.pdf: The file isn't there.`, `Not uploaded: ${w.userHome}: That is a folder, not a file.`, `Not uploaded: ${closed}: that file is one of the engine's own guarded places`]);
      expect((await w.upload(join(w.userHome, "gone.pdf"))).isError).toBe(true);
      expect((await w.upload()).isError).toBe(true);
    });
    expect(w.files()).toEqual([]);
    expect((await w.kept.list()).files.map((f) => [f.name, f.by, f.session]).sort()).toEqual([["costs.csv", "session", LUNA], ["plan.pdf", "session", LUNA]]);
  });

  test("the same file has the same id, and another one once the person deleted it or it was changed", async () => {
    const w = await world(), plan = w.file("plan.pdf", "%PDF"), id = async () => ID.exec((await w.upload(plan)).text)![0];
    await w.turn(async () => {
      const first = await id();
      expect(await id()).toBe(first);
      expect((await w.kept.list()).files).toHaveLength(1);
      w.file("plan.pdf", "%PDF 2");
      const second = await id();
      expect(second).not.toBe(first);
      await w.kept.remove([second]);
      expect(await id()).not.toBe(second);
    });
  });

  test("a full library gives no id and suggests transfer_files instead of a path", async () => {
    const w = await world("Studio", { free: 0 }), film = w.file("film.bin", "film");
    await w.turn(async () => {
      const r = await w.upload(film);
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/no room.*id.*transfer_files/i);
      expect((await w.send({ body: "The film.", attachmentIds: [film] })).isError).toBe(true);
    });
    expect(w.files()).toEqual([]);
  });

  test("a private conversation gives no id and refuses paths", async () => {
    const w = await world("Studio", { private: true }), plan = w.file("plan.txt", "plan");
    await w.turn(async () => {
      expect(await w.upload(plan)).toMatchObject({ isError: true, text: expect.stringMatching(/nothing in the library.*id/i) });
      expect((await w.send({ attachmentIds: [plan] })).isError).toBe(true);
    });
    expect(w.files()).toEqual([]);
  });
});

describe("attachmentIds", () => {
  test("a message with several, in their order, two of them with words; one that isn't the bot's to use is told, the others go", async () => {
    const w = await world(), cat = w.file("cat.png", PNG), dog = w.file("dog.png", Buffer.concat([PNG, Buffer.from("x")])), plan = w.file("plan.txt", "the plan");
    const other = (await w.kept.take({ name: "theirs.txt", by: "session", session: "s_other", from: { path: plan } }) as { id: string }).id;
    let ids: string[] = [], answer = "";
    await w.turn(async () => {
      ids = (await w.upload(cat, dog, plan)).text.match(IDS)!;
      answer = (await w.send({ body: "Here they are.", attachmentIds: [ids[1], other, ids[0], ids[2]], attachmentTitles: [{ title: " Rex\n", caption: "c".repeat(600) }, {}, {}, { title: " ", caption: "What we agreed" }] })).text;
    });
    expect(answer).toContain(`Not shown to the person: ${other}: it isn't a file of this conversation`);
    expect(answer).not.toContain("In the library");
    const [e] = w.files();
    expect(e!.files.map((f) => [f.n, f.name, f.kind, f.file, f.title, f.caption?.length])).toEqual([[1, "dog.png", "picture", ids[1], "Rex", 500], [2, "cat.png", "picture", ids[0], undefined, undefined], [3, "plan.txt", "file", ids[2], undefined, 14]]);
    expect(e!.caption).toBeUndefined();
    // The original is opened while it is what was sent, and the library's copy after.
    expect(await w.opens(e!.seq, 3)).toEqual({ from: plan, text: "the plan" });
    writeFileSync(plan, "written over");
    expect(await w.opens(e!.seq, 3)).toEqual({ from: "the library", text: "the plan" });
    // Sent on now, the card stands for the library's copy alone, and opens as any.
    await w.turn(async () => { await w.send({ attachmentIds: [ids[2]] }); });
    const again = w.files()[1]!;
    expect(again.files[0]).toMatchObject({ name: "plan.txt", written: ids[2] });
    expect(await openNamed(w.named, LUNA, { seq: again.seq, n: 1 }, "open")).toMatchObject({ name: "plan.txt", exists: true, size: 8 });
  });

  test("twelve pictures alone are one message: taken back they go together, and an app that doesn't know which belong together shows them all the same", async () => {
    const w = await world(), paths = Array.from({ length: 12 }, (_, i) => w.file(`p${i}.png`, Buffer.concat([PNG, Buffer.from([i])])));
    let answer = "";
    await w.turn(async () => {
      answer = (await w.send({ attachmentIds: (await w.upload(...paths)).text.match(IDS)! })).text;
      await w.send({ body: "All of them." });
    });
    const id = /^Sent: message (m\d+-\w{5})/.exec(answer)![1]!, [a, b] = w.t.page().filter((e) => e.type === "reply_files");
    expect([a!["message"], a!["of"], b!["message"], b!["of"]]).toEqual([id, undefined, id, id]);
    expect(w.files().map((e) => e.files.length)).toEqual([10, 2]);
    expect(answer).not.toContain("Not shown");
    for (const e of [a, b]) { const { message: _m, of: _of, ...older } = e!; expect(ReplyFilesEvent.safeParse(older).success).toBe(true); }
    expect((await w.t.model.call("SearchConversation", { by: "me", query: "" })).text).toContain("p11.png");
    await w.turn(async () => { expect((await w.t.model.call("EditMessage", { message: id, takeBack: true })).isError).toBe(false); });
    expect(w.files()).toEqual([]);
  });

  test("a file changed after its upload goes as it was uploaded", async () => {
    const w = await world(), plan = w.file("plan.txt", "first");
    await w.turn(async () => {
      const id = ID.exec((await w.upload(plan)).text)![0];
      writeFileSync(plan, "other");
      await w.send({ attachmentIds: [id] });
    });
    expect(await w.opens(w.files()[0]!.seq)).toEqual({ from: "the library", text: "first" });
  });

  test("what the person sent, what another session named and what it sent before go without an upload; nothing is kept twice", async () => {
    const w = await world(), photo = w.file(join(w.mossHome, "scratch", "luna", "attachments", "x", "photo.png"), PNG), report = w.file("report.txt", "from the agent");
    const theirs = (await w.kept.take({ name: "report.txt", by: "session", session: "s_agent", from: { path: report } }) as { id: string }).id;
    const n = w.t.ended();
    await w.t.side.host.sendUser(LUNA, { text: "look [Image #1]", device: "d_1", sentAt: w.t.clock.now(), clientMessageId: crypto.randomUUID(), images: [{ n: 1, path: photo, mimeType: "image/png" }] } as never);
    await until("the bot to have it", () => w.t.model.seen.length === 1);
    const mine = /\[In the library: Image #1 is (file_[0-9a-f]{32})\]/.exec(w.t.model.seen[0]!)?.[1];
    expect(w.t.model.seen[0]).toContain("photo.png]\n[In the library: ");
    expect((await w.send({ body: "Yours again.", attachmentIds: [mine] })).isError).toBe(false);
    expect((await w.send({ attachmentIds: [theirs] })).text).toContain("isn't a file of this conversation");
    w.t.model.ends();
    await w.t.turnOver(n + 1);
    w.t.side.host.deliver(LUNA, { from: "task-notification", agent: "s_agent", backend: "codex", stopReason: "end_turn", text: `Done. report.txt (${theirs})`, transcript: "" } as never);
    await until("the report", () => w.t.model.seen.length === 2);
    expect((await w.send({ body: "The agent's report.", attachmentIds: [theirs] })).isError).toBe(false);
    // (As our answers write it, with the file's name.)
    expect((await w.send({ body: "And once more.", attachmentIds: [theirs, theirs] })).isError).toBe(false);
    expect((await w.t.model.call("SearchConversation", { query: "once more" })).text).toContain(`[Files: report.txt (${theirs})]`);
    w.t.model.ends();
    await w.t.turnOver(n + 2);
    expect(w.files().map((e) => e.files.map((f) => [f.name, f.file]))).toEqual([[["photo.png", mine]], [["report.txt", theirs]], [["report.txt", theirs]]] as never);
    expect((await w.kept.list()).files).toHaveLength(2);
    // An uploaded id is `get_file`'s too, for this session and no other.
    const get = (session: string) => getFileTool({ kept: () => w.kept, out: undefined, session, folder: join(w.userHome, "got"), given: (id) => session === LUNA && givenTo(w.t.side.host.history(LUNA), id), said: (p) => p });
    let id = "";
    await w.turn(async () => { id = ID.exec((await w.upload(w.file("new.txt", "new"))).text)![0]; });
    expect([(await get(LUNA).run({ id })).isError, (await get("s_agent").run({ id })).isError]).toEqual([false, true]);
  });

  test("a library id copied with its name works and empty entries leave titles in place", async () => {
    const w = await world(), plan = w.file("plan.pdf", "%PDF");
    await w.turn(async () => {
      const id = ID.exec((await w.upload(plan)).text)![0];
      expect((await w.send({ attachmentIds: [" ", `plan.pdf (${id})`, "", id], attachmentTitles: [{}, { title: "Plan" }] })).isError).toBe(false);
      expect(w.files()).toMatchObject([{ files: [{ file: id, title: "Plan", written: plan }] }]);
    });
  });

  test("a path refuses the whole message before its words or files go out", async () => {
    const w = await world(), plan = w.file("plan.txt", "plan");
    await w.turn(async () => {
      const id = ID.exec((await w.upload(plan)).text)![0];
      for (const path of [plan, "plan.txt", "C:\\reports\\plan.txt", "file_bad", "/tmp/plan.txt (" + id + ")"]) {
        const r = await w.send({ body: "The plan.", attachmentIds: [id, path] });
        expect(r).toMatchObject({ isError: true, text: expect.stringMatching(/UploadFiles.*id/) });
      }
      expect((await w.send({ files: [plan] })).isError).toBe(true);
      expect(w.files()).toEqual([]);
      expect(w.t.page().some((e) => e["text"] === "The plan.")).toBe(false);
      expect((await w.send({ text: "The deck.", files: [id], files_title: "For Monday" })).isError).toBe(false);
    });
    expect(w.files()).toMatchObject([{ caption: "For Monday", files: [{ name: "plan.txt" }] }]);
  });

  test("a picture a tool saved has an id at once, and is kept only once it is sent", async () => {
    const w0 = join(realpathSync.native(tempDir("attach-tool-")), "drawn.png");
    const w = await world("Studio", { plugin: w0 });
    w.file(w0, PNG);
    let said = "";
    await w.turn(async () => { said = await w.draw(); });
    expect(said).toMatch(new RegExp(`^Saved an image to ${w0} \\(file_[0-9a-f]{32}\\)$`));
    expect((await w.kept.list()).files).toEqual([]);
    const id = ID.exec(said)![0];
    await w.turn(async () => { expect((await w.send({ body: "Drawn.", attachmentIds: [id] })).text).not.toContain("Not shown"); });
    expect(w.files()[0]!.files[0]).toMatchObject({ name: "drawn.png", kind: "picture", file: id });
    expect((await w.kept.list()).files.map((f) => f.id)).toEqual([id]);
  });

  test("after the engine started again a saved picture's id still stands for it, one that wasn't sent before and one that was", async () => {
    const drawn = join(realpathSync.native(tempDir("attach-tool-")), "drawn.png"), w = await world("Studio", { plugin: drawn });
    w.file(drawn, PNG);
    let id = "";
    await w.turn(async () => { id = ID.exec(await w.draw())![0]; });
    await w.restart();
    expect((await w.kept.list()).files).toEqual([]);
    await w.turn(async () => { expect((await w.send({ body: "Drawn.", attachmentIds: [id] })).text).not.toContain("Not shown"); });
    expect(w.files()[0]!.files[0]).toMatchObject({ name: "drawn.png", kind: "picture", file: id });
    expect((await w.kept.list()).files.map((f) => f.id)).toEqual([id]);
    await w.restart();
    rmSync(drawn);
    await w.turn(async () => { expect((await w.send({ attachmentIds: [id] })).text).not.toContain("Not shown"); });
    const again = w.files()[1]!;
    expect(again.files[0]).toMatchObject({ name: "drawn.png", file: id });
    expect(await openNamed(w.named, LUNA, { seq: again.seq, n: 1 }, "open")).toMatchObject({ exists: true, size: PNG.length });
  });
});

describe("the main environment", () => {
  test("off: an upload waits here and is sent; it goes over when that is back, and opens from there", async () => {
    const w = await world("Laptop"), plan = w.file("plan.txt", "plan");
    w.off.add("Studio");
    let id = "";
    await w.turn(async () => {
      id = ID.exec((await w.upload(plan)).text)![0];
      expect((await w.send({ body: "The plan.", attachmentIds: [id] })).isError).toBe(false);
    });
    expect((await w.kept.waiting()).map((x) => [x.computer, x.files])).toEqual([["Laptop", 1]]);
    w.off.delete("Studio");
    w.kept.handOn();
    await until("it to go over", () => w.studio.isMain() && w.studio.originals !== undefined && w.kept.keeper() === "Studio");
    for (const end = Date.now() + 4_000; (await w.studio.list()).files.length === 0 && Date.now() < end;) await Bun.sleep(10);
    expect((await w.studio.list()).files.map((f) => f.id)).toEqual([id]);
    rmSync(plan);
    expect(await w.opens(w.files()[0]!.seq)).toEqual({ from: "the library", text: "plan" });
    // Kept there now, it is sent again by its id; with that environment off, from what the conversation knows of it.
    await w.turn(async () => { expect((await w.send({ attachmentIds: [id] })).isError).toBe(false); });
    w.off.add("Studio");
    await w.turn(async () => { expect((await w.send({ attachmentIds: [id] })).isError).toBe(false); });
    expect(w.files().map((e) => [e.files[0]!.name, e.files[0]!.file])).toEqual([["plan.txt", id], ["plan.txt", id], ["plan.txt", id]]);
  });

  test("a file the person deleted from the library is not sent again", async () => {
    const w = await world(), plan = w.file("plan.txt", "plan");
    await w.turn(async () => {
      const id = ID.exec((await w.upload(plan)).text)![0];
      await w.send({ attachmentIds: [id] });
      await w.kept.remove([id]);
      expect((await w.send({ body: "Again.", attachmentIds: [id] })).text).toContain(`${id}: the person deleted it from the library`);
    });
    expect(w.files()).toHaveLength(1);
  });
});

describe("files", () => {
  test("go with the message, as they went before; one that isn't there is told", async () => {
    const w = await world(), t = w.t, plan = w.file("report.pdf", "%PDF-1.4");
    await w.turn(async () => {
      const report = ID.exec((await w.upload(plan)).text)![0], missing = "file_" + "0".repeat(32);
      const r = await t.model.call("MessagePerson", { body: "Here it is.", files: [report, missing], files_title: "The report" });
      expect(r.isError).toBe(false);
      expect(r.text).toContain("Not shown to the person");
      expect(r.text).toContain(missing);
      const alone = await t.model.call("MessagePerson", { files: [report] });
      expect(alone.text).toMatch(/^Sent: message m/);
      expect((await t.model.call("MessagePerson", { files: [missing] })).isError).toBe(true);
      expect((await t.model.call("MessagePerson", { body: " " })).isError).toBe(true);
    });
    const events = t.page().filter((e) => e.type === "assistant_message" || e.type === "reply_files");
    expect(events.map((e) => e.type)).toEqual(["assistant_message", "reply_files", "reply_files"]);
    expect(events[1]).toMatchObject({ caption: "The report", of: events[0]!["message"], message: events[0]!["message"], files: [{ name: "report.pdf" }] });
    expect(events[2]!["of"]).toBeUndefined();
    expect(events[2]!["message"]).not.toBe(events[0]!["message"]);
    // Taken back, a message goes with its files.
    await t.side.host.changeSaid(LUNA, String(events[0]!["message"]), null);
    expect(t.page().filter((e) => e.type === "assistant_message" || e.type === "reply_files")).toHaveLength(1);

  });
});
