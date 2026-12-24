// The terminal tabs beside a session, as its agent reads them: what stands on one, whose it is, waiting for output, the
// read rules of its folder, and which sessions are offered `Terminal` at all.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { plainOutput, TAB_KEPT_CHARS, TerminalTabs } from "../../computers/terminal-tabs";
import { World } from "./world";

setDefaultTimeout(60_000);
let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

const ESC = "\u001b";

describe("what a tab shows", () => {
  test("colours and cursor signs are gone; a line written over reads as it ended up", () => {
    expect(plainOutput(`${ESC}]0;moss${ESC}\\${ESC}[1;32m$${ESC}[0m bun tesx\b${ESC}[Kt\r\n${ESC}[31merror:${ESC}[0m no such file\r\n`)).toBe("$ bun test\nerror: no such file\n");
    expect(plainOutput("10%\r50%\r100%\r\ndone")).toBe("100%\ndone");
    expect(plainOutput(`building the app\r${ESC}[Kok\r\n`)).toBe("ok\n");
  });

  test("the last lines, with a word that there is more; the title a program set; the end of its shell", async () => {
    const t = new TerminalTabs();
    t.opened("a", "s1", "home/Studio/shop");
    expect(t.list("s1")).toEqual([{ id: "a", title: "shop", folder: "home/Studio/shop", running: true }]);
    t.output({ terminalId: "a", data: `${ESC}]0;npm run dev\u0007one\r\ntwo\r\nthree\r\n` });
    expect(await t.read("s1", "a", { lines: 2 })).toMatchObject({ title: "npm run dev", text: "two\nthree", more: true, running: true });
    t.output({ terminalId: "a", data: "", exited: { code: 3 } });
    expect(t.list("s1")[0]).toMatchObject({ running: false, exitCode: 3 });
    t.closed("a");
    expect(t.list("s1")).toEqual([]);
  });

  test("only the end of a long output is kept, from a line's start", async () => {
    const t = new TerminalTabs();
    t.opened("a", "s1");
    for (let i = 0; i < 6; i++) t.output({ terminalId: "a", data: `${"x".repeat(49_999)}\n` });
    t.output({ terminalId: "a", data: "last\n" });
    const r = await t.read("s1", "a", { lines: 1000 });
    expect(r.text.length).toBeLessThanOrEqual(TAB_KEPT_CHARS);
    expect(r.text.split("\n").every((l) => l === "last" || l.length === 49_999)).toBe(true);
    expect(r.text.endsWith("last")).toBe(true);
  });

  test("a waiting read answers once new output has settled, or when its time is over", async () => {
    const t = new TerminalTabs();
    t.opened("a", "s1");
    const waiting = t.read("s1", "a", { waitMs: 20_000 });
    t.output({ terminalId: "a", data: "Name? " });
    expect((await waiting).text).toBe("Name?");
    expect((await t.read("s1", "a", { waitMs: 20 })).text).toBe("Name?");
  });
});

async function sessions(allowed = true) {
  const tabs = new TerminalTabs();
  const judged: { served: string; as?: string; input: Record<string, unknown> }[] = [];
  const w = world = new World({
    terminals: { tabs, folder: async (p) => (p.startsWith("home/Studio") ? p.replace("home/Studio", "/Users/someone") : undefined) },
    pluginTools: {
      tools: async () => [], call: async (_s, c) => ({ content: [{ type: "text", text: `No tool named ${c.tool}` }], isError: true }),
      judge: async (_s, _ctx, c) => { judged.push({ served: c.served, ...(c.as === undefined ? {} : { as: c.as }), input: c.input }); return allowed ? { allowed: true } : { allowed: false, message: "Read was refused: a read rule of the person's covers that place." }; },
    },
  });
  const by = { kind: "user", device: "d".repeat(16), sentAt: w.clock.now() } as const;
  const mine = (await w.manager.start({ caller: { ...by, clientMessageId: "m1" }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" })).sessionId;
  const other = (await w.manager.start({ caller: { ...by, clientMessageId: "m2" }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" })).sessionId;
  const bots = (await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: "fake", prompt: "Go.", root: "home/Studio/project1" })).sessionId;
  const h = w.manager.bridgeHandlers();
  const call = async (id: string, input: unknown) => { const r = await h.call(id, { callId: "c1", tool: "Terminal", input }); return { text: (r.content as { text: string }[])[0]!.text, isError: r.isError }; };
  return { tabs, judged, mine, other, bots, h, call };
}

describe("Terminal", () => {
  test("a coding session of the person's lists and reads the tabs beside it, by the rules of the folder", async () => {
    const s = await sessions();
    expect((await s.call(s.mine, { do: "list" })).text).toContain("No terminal tab is open");
    s.tabs.opened("t1", s.mine, "home/Studio/project1");
    s.tabs.output({ terminalId: "t1", data: "$ bun test\r\n1 fail\r\n" });
    expect((await s.call(s.mine, { do: "list" })).text).toBe('- t1: "project1", open, opened in "home/Studio/project1"');
    expect(await s.call(s.mine, { do: "read" })).toEqual({ text: '"project1", open\n\n$ bun test\n1 fail', isError: false });
    expect(s.judged).toEqual([{ served: "Read", as: "Terminal", input: { file_path: "/Users/someone/project1" } }]);
    // Another session doesn't see it.
    expect((await s.call(s.other, { do: "list" })).text).toContain("No terminal tab is open");
    expect((await s.call(s.other, { do: "read", tab: "t1" })).isError).toBe(true);
  });

  test("with several it asks which; one whose folder may not be read is refused in the rule's words", async () => {
    const s = await sessions(false);
    s.tabs.opened("t1", s.mine, "home/Studio/project1");
    s.tabs.output({ terminalId: "t1", data: "kept from it\r\n" });
    const no = await s.call(s.mine, { do: "read" });
    expect(no.isError).toBe(true);
    expect(no.text).toContain("a read rule of the person's covers that place");
    expect(no.text).not.toContain("kept from it");
    s.tabs.opened("t2", s.mine, "home/Other/x");
    expect((await s.call(s.mine, { do: "read" })).text).toContain("name one");
    expect((await s.call(s.mine, { do: "read", tab: "t2" })).text).toContain("another environment's folder");
  });

  test("it waits to be loaded, and a bot's agent, with no terminal beside it, isn't offered it", async () => {
    const s = await sessions();
    const tools = async (id: string) => (await s.h.tools(id)).tools;
    const mine = (await tools(s.mine)).find((t) => t.name === "Terminal");
    expect(mine === undefined || mine.preload !== true).toBe(true);
    expect((await tools(s.bots)).map((t) => t.name)).not.toContain("Terminal");
    expect((await s.call(s.bots, { do: "list" })).isError).toBe(true);
  });
});
