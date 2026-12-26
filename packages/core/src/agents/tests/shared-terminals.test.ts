// The terminals of a session on two environments: a command of a reply pressed at one runs where the session is kept, what it says stands at both, and it is
// typed to, stopped and closed from either. Both sides are the product's own parts; between them stands what a link carries, as JSON, and can be cut.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionView, type Caller } from "@waifucave/moss-protocol";
import { AgentTerminals } from "../../computers/agent-terminals";
import { appTerminals } from "../../computers/app-terminals";
import { ANEW, SharedTerminals } from "../../computers/shared-terminals";
import { TAB_KEPT_CHARS, TerminalTabs } from "../../computers/terminal-tabs";
import { ContractError } from "../../contracts/common";
import type { MossConn } from "../../ipc/moss";
import { OneDoor } from "../../links/one-door";
import { waitFor } from "./world";

setDefaultTimeout(30_000);
const posix = process.platform !== "win32";
const S = "c_shop00001", APP: Caller = { kind: "user", client: "app" };
const LINE = 'printf "Which colour? "; read c; echo "painted it $c"; exit 3';
const REPLY = `Run it:\n\n\`\`\`sh\n${LINE}\n\`\`\`\n`, AT = REPLY.indexOf("```");
type Tabs = NonNullable<SessionView["terminals"]>;
let made: AgentTerminals | undefined;
afterEach(() => { made?.closeAll(); made = undefined; });

function world(reply = REPLY) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "moss-shared-")));
  const link = { up: true, tells: 0 };
  const cross = async <T>(v: unknown, to: (v: never) => Promise<unknown> | unknown): Promise<T> => {
    if (!link.up) throw new ContractError("computer_offline", "Studio can't be reached now, and this session is there. Try again when it is back.");
    const r = await to(JSON.parse(JSON.stringify(v)) as never);
    if (!link.up) throw new ContractError("computer_offline", "the link went");
    return JSON.parse(JSON.stringify(r ?? null)) as T;
  };
  const views: Record<"Studio" | "Laptop", Tabs> = { Studio: [], Laptop: [] };
  // ---- Studio keeps the session ----
  const book = new TerminalTabs();
  const agent = made = new AgentTerminals({
    book, inside: () => { throw new Error("not here"); }, changed: (id, tabs) => { views.Studio = tabs; studio.changed(id, tabs); },
    shell: (_cwd, command) => ({ cmd: ["/bin/sh", "-c", command], env: { PATH: "/usr/bin:/bin", TERM: "xterm-256color" } }),
  });
  const studio: SharedTerminals = new SharedTerminals({
    keeper: () => undefined, keeps: () => true, act: () => { throw new Error("Studio asks nobody"); }, up: () => (link.up ? ["Laptop"] : []), show: () => {},
    tell: (_c, told) => { link.tells++; return cross(told, (t) => laptop.hear("Studio", t)); }, kept: (id, tab) => book.kept(id, tab), againMs: 20,
  });
  agent.onOutput((o) => studio.said(o));
  const none = { open: async () => ({ terminalId: "x" }), write: async () => {}, resize: async () => {}, close: async () => {}, onOutput: () => () => {}, folderHere: async () => cwd };
  const there = appTerminals({ terminals: none, tabs: book, agent: () => agent, coreEvent: () => 0, shared: () => studio, computerOf: (d) => (d === "laptop" ? "Laptop" : undefined), reply: { text: (id, seq) => (id === S && seq === 7 ? reply : undefined), folder: () => "home/Studio/shop" } });
  // ---- the person sits at Laptop ----
  let knows = true;
  const act = (_c: string, a: { method: string; params: Record<string, unknown> }) => cross(a, (x: typeof a) => there.handlers[x.method]!({ connId: -1, role: "app", caller: APP, follows: new Map(), from: { device: "laptop" } } as unknown as MossConn, x.params));
  const laptop: SharedTerminals = new SharedTerminals({ keeper: (id) => (id === S && knows ? "Studio" : undefined), keeps: () => false, act, up: () => [], tell: async () => ({}), show: (_id, tabs) => { views.Laptop = tabs; }, kept: () => undefined });
  const heard = new Map<MossConn, string>();
  const window = () => { const c = { connId: heard.size + 1, role: "app", caller: APP, follows: new Map() } as unknown as MossConn; heard.set(c, ""); return c; };
  const here = appTerminals({ terminals: none, tabs: new TerminalTabs(), agent: () => undefined, shared: () => laptop, coreEvent: (e, o) => { for (const c of heard.keys()) if (o?.to?.(c)) heard.set(c, heard.get(c)! + (e as unknown as { data: string }).data); return 0; } });
  const door = new OneDoor({ there: () => ({ acts: (id: string) => (id === S ? "Studio" : undefined), act, settled: async () => {}, others: () => ["Studio"], linked: () => link.up }) as never });
  const call = (conn: MossConn, method: string, params: Record<string, unknown>) => door.through(method, params, conn.caller, () => here.handlers[method]!(conn, params));
  return { link, views, agent, book, studio, laptop, heard, window, call, know: (on: boolean) => { knows = on; }, run: (conn: MossConn, at = AT, line = LINE) => call(conn, "terminal.runLine", { session: S, seq: 7, at, line }) as Promise<{ terminalId: string }> };
}
const why = (p: Promise<unknown>) => p.then(() => "it was done", (e: Error) => e.message);

test("the phone opens and manages a terminal in the session's own folder", async () => {
  const rows: unknown[] = [];
  const heard: unknown[] = [];
  let output!: (o: { terminalId: string; data: string }) => void;
  const panel = appTerminals({
    coreEvent: (e, options) => { if (options?.to?.(conn)) heard.push(e["data"]); return 1; },
    tabs: new TerminalTabs(),
    sessionFolder: (id) => id === S ? { computer: "Studio", cwd: "home/Studio/shop" } : undefined,
    terminals: {
      open: async (p) => { rows.push(p); return { terminalId: "tab" }; },
      write: async (id, data, opts) => { rows.push([id, data, opts.paste]); },
      resize: async (id, cols, lines) => { rows.push([id, cols, lines]); },
      close: async (id) => { rows.push(id); }, onOutput: (fn) => { output = fn; return () => {}; }, folderHere: async () => "",
    },
  });
  const conn = { connId: 7, role: "remote", caller: { kind: "user", client: "ios", device: "phone" }, follows: new Map() } as unknown as MossConn;
  const params = { session: S, computer: "Studio", cols: 80, rows: 24 };
  await expect(panel.handlers["terminal.open"]!(conn, { ...params, session: "missing" })).rejects.toThrow("session");
  await panel.handlers["terminal.open"]!(conn, params);
  const tab = { session: S, terminalId: "tab" };
  output({ terminalId: "tab", data: "one" });
  await expect(panel.handlers["terminal.join"]!(conn, { ...tab, session: "missing", watch: false })).rejects.toThrow("session");
  await panel.handlers["terminal.join"]!(conn, { ...tab, watch: false });
  output({ terminalId: "tab", data: "two" });
  expect(heard).toEqual(["one"]);
  expect(await panel.handlers["terminal.join"]!(conn, tab)).toEqual({ data: "onetwo" });
  output({ terminalId: "tab", data: "three" });
  expect(heard).toEqual(["one", "three"]);
  await panel.handlers["terminal.write"]!(conn, { ...tab, data: "hello", paste: true });
  await panel.handlers["terminal.resize"]!(conn, { ...tab, cols: 90, rows: 30 });
  await panel.handlers["terminal.close"]!(conn, tab);
  await panel.close();
  expect(rows).toEqual([{ ...params, cwd: "home/Studio/shop" }, ["tab", "hello", true], ["tab", 90, 30], "tab"]);
});

test.skipIf(!posix)("pressed at one, it runs where the session is; its lines come back, the answer typed here reaches it, and its end stands at both", async () => {
  const w = world(), c = w.window();
  const { terminalId } = await w.run(c);
  await waitFor(() => (w.views.Laptop.length === 1 ? true : undefined), "the terminal listed at the other");
  expect(w.views.Laptop).toEqual([{ id: terminalId, title: LINE.slice(0, 60), running: true, line: { seq: 7, at: AT } }]);
  const kept = await w.call(c, "terminal.join", { session: S, terminalId }) as { data: string };
  const all = () => kept.data + w.heard.get(c)!;
  await waitFor(() => (all().includes("Which colour?") ? true : undefined), "its question");
  for (const k of "green\r") void w.call(c, "terminal.write", { terminalId, data: k });
  await waitFor(() => (all().includes("painted it green") ? true : undefined), "its answer");
  await waitFor(() => (w.views.Laptop[0]!.running ? undefined : true), "its end");
  expect(w.views.Laptop[0]).toEqual({ ...w.views.Studio[0]! });
  expect(w.views.Laptop[0]!.code).toBe(3);
  // Word for word what stands there, nothing twice, nothing left out.
  expect(all()).toBe(w.book.kept(S, terminalId)!.data);
  // Its agent, there, reads it.
  expect((await w.book.read(S, terminalId)).text).toContain("painted it green");
  // Closed here, it is gone there.
  await w.call(c, "terminal.close", { terminalId });
  expect([w.views.Studio, w.agent.has(terminalId)]).toEqual([[], false]);
  await waitFor(() => (w.views.Laptop.length === 0 ? true : undefined), "gone here too");
});

test.skipIf(!posix)("that environment out of reach: Run says so and starts nothing; a terminal that ran is shown as out of reach, and as it is once it is back", async () => {
  const w = world(), c = w.window();
  const { terminalId } = await w.run(c);
  await waitFor(() => (w.views.Laptop.length === 1 ? true : undefined), "the terminal");
  await w.call(c, "terminal.join", { session: S, terminalId });
  await waitFor(() => (w.book.kept(S, terminalId)!.data.includes("Which colour?") ? true : undefined), "its question");
  w.link.up = false;
  w.laptop.lost("Studio");
  w.studio.lost("Laptop");
  expect(w.views.Laptop[0]).toMatchObject({ running: true, away: true });
  expect(await why(w.run(c))).toContain("Studio can't be reached now");
  expect(await why(w.call(c, "terminal.write", { terminalId, data: "x" }))).toContain("Studio can't be reached now");
  // It goes on there meanwhile.
  await w.agent.write(terminalId, "red\r");
  await waitFor(() => (w.views.Studio[0]!.running ? undefined : true), "its end there");
  expect(w.views.Laptop[0]).toMatchObject({ running: true, away: true });
  w.link.up = true;
  w.studio.linked("Laptop");
  await waitFor(() => (w.heard.get(c)!.includes("painted it red") ? true : undefined), "all that was missed");
  expect(w.views.Laptop[0]).toEqual(w.views.Studio[0]!);
  expect(w.heard.get(c)!.endsWith(`${ANEW}${w.book.kept(S, terminalId)!.data}`)).toBe(true);
});

test.skipIf(!posix)("much at once comes whole at its end, in few pieces; one nobody looks at any more is told no further", async () => {
  const many = "i=0; while [ $i -lt 40000 ]; do echo \"line $i\"; i=$((i+1)); done";
  const reply = `\`\`\`sh\n${many}\n\`\`\`\n`, w = world(reply), c = w.window();
  const { terminalId } = await w.run(c, 0, many);
  await waitFor(() => (w.views.Laptop.length === 1 ? true : undefined), "the terminal");
  const kept = await w.call(c, "terminal.join", { session: S, terminalId }) as { data: string };
  await waitFor(() => ((kept.data + w.heard.get(c)!).includes("line 39999") ? true : undefined), "its last line");
  const all = kept.data + w.heard.get(c)!;
  expect(all.slice(-50_000)).toBe(w.book.kept(S, terminalId)!.data.slice(-50_000));
  expect(all.length).toBeLessThan(TAB_KEPT_CHARS * 12);
  // The window goes; the next thing said there finds nobody.
  for (const off of (c as unknown as { follows: Map<string, () => void> }).follows.values()) off();
  const sleep = await w.agent.run({ session: S, command: many, cwd: tmpdir(), line: { seq: 7, at: 0 } });
  await waitFor(() => (w.agent.of(S).find((t) => t.id === sleep)!.running ? undefined : true), "its second end");
  const tells = w.link.tells;
  await w.agent.run({ session: S, command: "echo once more", cwd: tmpdir(), line: { seq: 7, at: 0 } });
  await waitFor(() => (w.agent.of(S).find((t) => t.id === sleep)!.running ? undefined : true), "its third");
  // (The list alone: that it runs, and that it ended.)
  expect(w.link.tells - tells).toBeLessThanOrEqual(2);
});

test.skipIf(!posix)("a session that isn't listed there yet is told again; another environment's word on a session it doesn't keep changes nothing", async () => {
  const w = world(), c = w.window();
  w.know(false);
  await w.run(c);
  await Bun.sleep(40);
  expect(w.views.Laptop).toEqual([]);
  w.know(true);
  await waitFor(() => (w.views.Laptop.length === 1 ? true : undefined), "the terminal, told again");
  expect(w.laptop.hear("Tower", { session: S, terminals: [] })).toEqual({ ok: true, gone: true });
  expect(w.views.Laptop).toHaveLength(1);
});
