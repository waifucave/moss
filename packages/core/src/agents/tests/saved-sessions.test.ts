// Where Claude Code and Codex keep a conversation, as their plugins' quirks files say it (agents/saved-sessions.ts): what of it goes along, where it
// comes to lie, and what is said when it can't. Everything here lies in made-up folders of a temporary home; no agent is run.
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readQuirksFile } from "../plugin-backends";
import { folderKey, SavedSessions } from "../saved-sessions";

const temps: string[] = [];
afterAll(() => { for (const t of temps) rmSync(t, { recursive: true, force: true }); });

const declOf = (agent: string) => readQuirksFile(join(import.meta.dir, `../../../../../plugins/moss/plugins/agent-${agent}`), "quirks.json").savedSessions!;
const LONG_AGO = new Date(Date.now() - 3_600_000);

test("a current session export keeps flat message ids, the words and their order when imported back", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "moss-import-")));
  temps.push(dir);
  const sid = "ses_123456789012345", msg = "msg_123456789012345";
  let text = JSON.stringify({ unrelated: "outside the conversation", info: { id: sid, location: { directory: dir } }, messages: [
    { id: msg, type: "user", text: msg }, { id: "msg_223456789012345", type: "assistant", content: [], credentialID: "local-reference" },
  ] });
  const store = new SavedSessions({ name: "OpenCode", decl: declOf("opencode"), env: () => ({}), command: async (args) => {
    if (args[1] === "export") return text;
    text = readFileSync(args[2]!, "utf8");
    return "";
  } });
  const { files } = await store.look(sid, dir, undefined, dir);
  const transfer = readFileSync(files[0]!.path, "utf8");
  expect(transfer).not.toContain("local-reference");
  expect(transfer).not.toContain("outside the conversation");
  const id = await store.commands!.importSession(files.map(f => ({ ...f, from: f.path })), sid, dir);
  const copy = JSON.parse(text);
  expect(id).not.toBe(sid);
  expect(copy.info.id).toBe(id);
  expect(copy.messages[0].id).not.toBe(msg);
  expect(copy.messages[0].text).toBe(msg);
  expect(copy.messages.map((m: { type: string }) => m.type)).toEqual(["user", "assistant"]);
});

test("a session back on its first environment gets fresh record ids, with its references intact and its words unchanged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-import-"));
  temps.push(dir);
  const sid = "ses_123456789012345", msg = "msg_123456789012345";
  const old = JSON.stringify({ info: { id: sid }, messages: [{ info: { id: msg, sessionID: sid }, parts: [{ id: "prt_123456789012345", messageID: msg, text: msg }] }] });
  let text = old;
  const store = new SavedSessions({ name: "OpenCode", decl: declOf("opencode"), env: () => ({}), command: async (args) => {
    if (args[1] === "export") return text;
    text = readFileSync(args[2]!, "utf8");
    return "";
  } });
  const before = await store.look(sid, dir);
  expect(readdirSync(dir)).toEqual([]);
  const { files } = await store.look(sid, dir, before.stamp, dir);
  const id = await store.commands!.importSession(files.map((f) => ({ ...f, from: f.path })), sid, dir);
  const copy = JSON.parse(text);
  expect(id).not.toBe(sid);
  expect(copy.info.id).toBe(id);
  expect(copy.messages[0].info.sessionID).toBe(id);
  expect(copy.messages[0].info.id).not.toBe(msg);
  expect(copy.messages[0].parts[0]).toMatchObject({ messageID: copy.messages[0].info.id, text: msg });
  text = old.replace(msg, "msg_changed");
  expect(await store.still(sid, dir, before.stamp)).toBe(false);
  await expect(store.look(sid, dir, before.stamp)).rejects.toThrow("outside MOSS");
  text = "incomplete";
  await expect(store.look(sid, dir)).rejects.toThrow("couldn't export");
});
function home(agent: "claude-code" | "codex", files: Record<string, string | Uint8Array> = {}, env: Record<string, string> = {}, quietMs = 40) {
  const at = realpathSync(mkdtempSync(join(tmpdir(), "moss-saved-")));
  temps.push(at);
  const put = (path: string, body: string | Uint8Array) => { mkdirSync(dirname(join(at, path)), { recursive: true }); writeFileSync(join(at, path), body); utimesSync(join(at, path), LONG_AGO, LONG_AGO); };
  for (const [p, b] of Object.entries(files)) put(p, b);
  const saved = new SavedSessions({ decl: declOf(agent), name: agent === "codex" ? "Codex" : "Claude Code", env: () => ({ PATH: join(at, "bin"), HOME: at, USERPROFILE: at, ...env }), quietMs, now: () => 7 });
  const all = () => (readdirSync(at, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(at.length + 1).replaceAll("\\", "/")).sort();
  return { at, put, saved, all, read: (p: string) => readFileSync(join(at, p), "utf8") };
}
type Home = ReturnType<typeof home>;
/** The conversation, taken from one home to a session in `root` in another. */
async function go(from: Home, to: Home, sid: string, was: string, root: string) {
  const { files } = await from.saved.look(sid, was);
  return { rels: files.map((f) => f.rel), back: await to.saved.put(files.map((f) => ({ rel: f.rel, from: f.path, size: f.size })), sid, root) };
}

const A = "0f0e0d0c-1111-4222-8333-444455556666", B = "0f0e0d0c-aaaa-4bbb-8ccc-ddddeeeeffff", C = "0f0e0d0c-1234-4234-8234-123412341234";
const day = "sessions/2026/12/24", roll = (id: string, at = "2026-12-24T10-00-00") => `${day}/rollout-${at}-${id}.jsonl`;
const meta = (id: string, base?: string) => `${JSON.stringify({ timestamp: "t", type: "session_meta", payload: { id, cwd: "/was", ...(base === undefined ? {} : { history_base: { thread_id: base, end_ordinal_exclusive: 3, end_byte_offset: 90 } }) } })}\n`;

test("Claude Code: the conversation, its sub-agents and its long results go, under the new folder's name; no other's, and nothing of the agent's own", async () => {
  const was = "/Users/me/shop", now = "/Users/me/MOSS/shop.v2", key = folderKey(was);
  expect([key, folderKey(now)]).toEqual(["-Users-me-shop", "-Users-me-MOSS-shop-v2"]);
  const from = home("claude-code", {
    [`.claude/projects/${key}/${A}.jsonl`]: "one\ntwo\n", [`.claude/projects/${key}/${A}/subagents/agent-1.jsonl`]: "sub", [`.claude/projects/${key}/${A}/tool-results/x.txt`]: "long",
    [`.claude/projects/${key}/${A}/mcp-tasks/t.json`]: "{}", [`.claude/projects/${key}/${B}.jsonl`]: "other", [`.claude/projects/${key}/memory/MEMORY.md`]: "notes", ".claude/.credentials.json": "x", ".claude/settings.json": "{}",
  });
  const to = home("claude-code"), before = from.all();
  const { rels } = await go(from, to, A, was, now);
  expect(rels.sort()).toEqual([`${A}.jsonl`, `${A}/subagents/agent-1.jsonl`, `${A}/tool-results/x.txt`]);
  expect(to.all()).toEqual([`${A}.jsonl`, `${A}/subagents/agent-1.jsonl`, `${A}/tool-results/x.txt`].map((r) => `.claude/projects/${folderKey(now)}/${r}`));
  expect(to.read(`.claude/projects/${folderKey(now)}/${A}.jsonl`)).toBe("one\ntwo\n");
  expect(from.all()).toEqual(before);
});

test("Claude Code: back where an older copy lies, that one is set aside and kept, and comes back when the move doesn't come about", async () => {
  const was = "/Users/me/shop", now = "/Users/me/MOSS/shop", old = `.claude/projects/${folderKey(was)}`;
  const from = home("claude-code", { [`.claude/projects/-x/${A}.jsonl`]: "one\ntwo\nthree\n" });
  const to = home("claude-code", { [`${old}/${A}.jsonl`]: "one\n", [`${old}/${A}/subagents/a.jsonl`]: "sub", [`${old}/${B}.jsonl`]: "other" }), before = to.all();
  const { back } = await go(from, to, A, "/x", now);
  expect(to.all()).toEqual([`.claude/projects/${folderKey(now)}/${A}.jsonl`, `${old}/${A}.jsonl.superseded-7`, `${old}/${A}.superseded-7/subagents/a.jsonl`, `${old}/${B}.jsonl`].sort());
  expect(to.read(`${old}/${A}.jsonl.superseded-7`)).toBe("one\n");
  // The agent finds the one that came, and only that.
  expect((await to.saved.filesOf(A, "/elsewhere")).map((f) => f.size)).toEqual([14]);
  await back();
  expect(to.all()).toEqual(before);
  expect(to.read(`${old}/${A}.jsonl`)).toBe("one\n");
});

test("Codex: the conversation goes to the same place, packed or not, with the ones it began from; its sign-in, its settings and other conversations stay", async () => {
  const packed = Bun.zstdCompressSync(Buffer.from(meta(B, C)));
  const from = home("codex", {
    [`.codex/${roll(A)}`]: meta(A, B), [`.codex/${roll(B, "2026-12-23T09-00-00")}.zst`]: packed, [`.codex/archived_sessions/rollout-2026-12-01T09-00-00-${C}.jsonl`]: meta(C),
    [`.codex/${roll("0f0e0d0c-9999-4999-8999-999999999999")}`]: meta("x"), ".codex/auth.json": "x", ".codex/config.toml": "x", ".codex/session_index.jsonl": "x",
  });
  const to = home("codex");
  const { rels } = await go(from, to, A, "/was", "/now");
  expect(rels.sort()).toEqual([roll(A), `${roll(B, "2026-12-23T09-00-00")}.zst`, `archived_sessions/rollout-2026-12-01T09-00-00-${C}.jsonl`].sort());
  expect(to.all()).toEqual(rels.map((r) => `.codex/${r}`).sort());
  expect(to.read(`.codex/${roll(A)}`)).toBe(meta(A, B));
});

test("Codex: a conversation whose beginning isn't here any more isn't moved", async () => {
  const from = home("codex", { [`.codex/${roll(A)}`]: meta(A, B) });
  await expect(from.saved.look(A, "/was")).rejects.toThrow("began from another one of Codex, whose record isn't on this environment any more");
});

test("Codex: a conversation gone back in has two files, and both go; one named as another isn't taken in its place", async () => {
  const two = `${day}/rollout-2026-12-24T11-00-00-${A}_${B}.jsonl`;
  const from = home("codex", { [`.codex/${roll(A)}`]: meta(A), [`.codex/${two}`]: meta(A), [`.codex/${day}/rollout-2026-12-24T12-00-00-${B}_${C}.jsonl`]: meta(B) });
  expect((await from.saved.look(A, "/was")).files.map((f) => f.rel).sort()).toEqual([roll(A), two].sort());
});

test("Codex: back under the same name, the older copy is set aside; what it began from stays where it is in use", async () => {
  const from = home("codex", { [`.codex/${roll(A)}`]: `${meta(A, B)}more\n`, [`.codex/${roll(B)}`]: meta(B) });
  const to = home("codex", { [`.codex/${roll(A)}`]: meta(A, B), [`.codex/${roll(B)}`]: `${meta(B)}went on here\n` }), before = to.all();
  const { back } = await go(from, to, A, "/was", "/now");
  expect(to.all()).toEqual([roll(A), `${roll(A)}.superseded-7`, roll(B)].map((r) => `.codex/${r}`).sort());
  expect([to.read(`.codex/${roll(A)}`), to.read(`.codex/${roll(A)}.superseded-7`), to.read(`.codex/${roll(B)}`)]).toEqual([`${meta(A, B)}more\n`, meta(A, B), `${meta(B)}went on here\n`]);
  await back();
  expect([to.all(), to.read(`.codex/${roll(A)}`)]).toEqual([before, meta(A, B)]);
});

test("Codex: pictures it keeps apart are seen, also in a packed file, and words that only look like it aren't", async () => {
  const line = `${JSON.stringify({ type: "response_item", payload: {}, images: [{ pointer: "/payload/x", digest: "ab", prefix: "data:image/png;base64," }] })}\n`;
  const looks = `${JSON.stringify({ type: "event_msg", payload: { text: '"images":[{"digest":"ab"}]', args: { images: [{ digest: "ab" }] } } })}\n`;
  const at = (body: string | Uint8Array, end = "") => home("codex", { [`.codex/${roll(A)}${end}`]: body }).saved.look(A, "/was").then((l) => l.apart);
  expect([await at(meta(A) + line), await at(Bun.zstdCompressSync(Buffer.from(meta(A) + line)), ".zst"), await at(meta(A) + looks)]).toEqual(["pictures", "pictures", undefined]);
  await expect(at(`${meta(A)}{"images":[{"digest"`)).rejects.toThrow("can't be read");
});

test("its folder is where the person's own variable says, for an agent whose launch passes that on", async () => {
  const other = realpathSync(mkdtempSync(join(tmpdir(), "moss-saved-")));
  temps.push(other);
  const h = home("codex", {}, { CODEX_HOME: other });
  mkdirSync(join(other, day), { recursive: true });
  writeFileSync(join(other, roll(A)), meta(A));
  expect((await h.saved.filesOf(A, "/was")).map((f) => f.path)).toEqual([join(other, roll(A))]);
});

test("one that is still written to while MOSS's agent rests is open elsewhere, and isn't moved", async () => {
  const path = `.claude/projects/-was/${A}.jsonl`, h = home("claude-code", { [path]: "one\n" });
  const { stamp } = await h.saved.look(A, "/was");
  expect([await h.saved.still(A, "/was", stamp), (await h.saved.look(A, "/was", stamp)).stamp]).toEqual([true, stamp]);
  // Written once more, and then left alone: that alone is no reason, unless nothing of MOSS's did it.
  appendFileSync(join(h.at, path), "two\n");
  expect((await h.saved.look(A, "/was")).files[0]!.size).toBe(8);
  expect(await h.saved.still(A, "/was", stamp)).toBe(false);
  await expect(h.saved.look(A, "/was", stamp)).rejects.toThrow("wrote to this session outside MOSS just now");
  // (With a pause long enough that a busy machine doesn't look like one at rest.)
  const busy = home("claude-code", { [path]: "one\n" }, {}, 1_000), more = () => appendFileSync(join(busy.at, path), "more\n");
  more();
  const writing = setInterval(more, 10);
  try { await expect(busy.saved.look(A, "/was")).rejects.toThrow("Close it there, then move it."); } finally { clearInterval(writing); }
});

test("a name that isn't the conversation's is refused, and nothing is left of it", async () => {
  for (const [agent, rel] of [["claude-code", "../settings.json"], ["claude-code", `${B}.jsonl`], ["claude-code", `${A}/mcp-tasks/x`], ["codex", "auth.json"], ["codex", `sessions/../auth.json`], ["codex", "config.toml"]] as const) {
    const h = home(agent, { "from.txt": "x" });
    await expect(h.saved.put([{ rel, from: join(h.at, "from.txt"), size: 1 }], A, "/now")).rejects.toThrow("a name that isn't its own");
    expect(h.all()).toEqual(["from.txt"]);
  }
});

test.skipIf(process.platform === "win32")("signed in is what the agent's own command says, once the program is known to be that agent", async () => {
  const h = home("codex");
  const program = (body: string) => { mkdirSync(join(h.at, "bin"), { recursive: true }); writeFileSync(join(h.at, "bin/codex"), `#!/bin/sh\n${body}\n`); chmodSync(join(h.at, "bin/codex"), 0o755); };
  expect(await h.saved.signedIn()).toBe(false);
  const asks = (exit: number, says = "codex-cli 1.2.3") => program(`if [ "$1" = "--version" ]; then echo "${says}"; exit 0; fi\n[ "$1 $2" = "login status" ] || exit 9\necho "key sk-dummy"\nexit ${exit}`);
  asks(0);
  expect(await h.saved.signedIn()).toBe(true);
  asks(1);
  expect(await h.saved.signedIn()).toBe(false);
  asks(0, "something else");
  expect(await h.saved.signedIn()).toBe(false);
  expect(existsSync(join(h.at, ".codex"))).toBe(false);
});
