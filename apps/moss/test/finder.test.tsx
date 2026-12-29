// The search over the bots' conversations (window/list/Finder.tsx): what it finds, and that nothing holds it up.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "bun:test";
import type { BotRow, ConversationPage, Message, MossBridge } from "../src/shared/view";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: (_, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => ({ addColorStop() {} }) : () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { Finder, PACE } = await import("../src/window/list/Finder");
afterEach(cleanup);
PACE.againMs = 1;

/** Until it is so, two seconds at most. The conversations are read on their own: what that draws is drawn inside `act`, whichever file ran before this one. */
const until = async (is: () => boolean) => { for (let n = 0; n < 80 && !is(); n++) await act(async () => { await new Promise((go) => setTimeout(go, 25)); }); };
const bot = (id: string, name: string): BotRow => ({ id, name, mood: "idle", unread: false });
const says = (n: number, text: string, more: Partial<Message> = {}): Message => ({ id: `m${n}`, seq: n, from: "bot", at: n, text, ...more });

async function open(bots: BotRow[], talks: Record<string, () => ConversationPage | { waiting: true }>) {
  const went: unknown[] = [];
  window.moss = { conversation: async (id: string) => talks[id]!() } as unknown as MossBridge;
  const r = render(<Finder bots={bots} empty="" opener={() => null} onOpen={(...to) => went.push(to)} onClose={() => {}} />);
  const type = async (value: string) => { await act(async () => { fireEvent.change(r.container.querySelector("input")!, { target: { value } }); }); await act(async () => { await new Promise((go) => setTimeout(go, 30)); }); };
  const found = () => [...r.container.querySelectorAll("[data-find]")].map((e) => e.getAttribute("data-find"));
  return { r, went, type, found, key: (key: string) => act(async () => { fireEvent.keyDown(r.container.querySelector("input")!, { key }); }) };
}
const page = (...messages: Message[]): ConversationPage => ({ hasMore: false, messages } as unknown as ConversationPage);

test("one conversation that can't be read hides nothing of the others; one that is late is asked again", async () => {
  let asked = 0;
  const f = await open([bot("ash", "Ash"), bot("kite", "Kite"), bot("wren", "Wren")], {
    ash: () => { throw new Error("not now"); }, kite: () => page(says(1, "The lantern is lit")), wren: () => (++asked < 2 ? { waiting: true } : page(says(2, "A lantern for you"))),
  });
  await f.type("lantern");
  await until(() => f.found().length === 2);
  expect(f.found()).toEqual(["wren/m2", "kite/m1"]);
  await until(() => f.r.container.querySelector("[data-missed]") !== null);
  expect(f.r.container.querySelector("[data-missed]")?.textContent).toBe("What was said with Ash couldn't be read.");
});

test("a late conversation keeps its tries while a long one is read", async () => {
  let asked = 0, page = 20;
  const f = await open([bot("kite", "Kite"), bot("wren", "Wren")], {
    kite: () => ({ hasMore: --page > 0, before: page, messages: [says(page, `note ${page}`)] }) as unknown as ConversationPage, wren: () => (++asked < 4 ? { waiting: true } : { hasMore: false, messages: [says(99, "The lantern")] } as unknown as ConversationPage),
  });
  await f.type("lantern");
  await until(() => f.found().length === 1);
  expect(f.found()).toEqual(["wren/m99"]);
  expect(f.r.container.querySelector("[data-missed]")).toBeNull();
});

test("the mark stands on the found word after an empty line, a run of spaces and a block of code", async () => {
  const f = await open([bot("kite", "Kite")], { kite: () => page(says(1, "Here:\n```\nlamp = 1\n```\n\n\nand  then   the lantern is lit")) });
  await f.type("lantern");
  expect(f.r.container.querySelector("mark")?.textContent).toBe("lantern");
  await f.type('"then the lantern"');
  expect(f.r.container.querySelector("mark")?.textContent?.replace(/\s+/g, " ")).toBe("then the lantern");
});

test("words in any order, a phrase in quotes, accents, Japanese and a Mac's own spelling of a file's name", async () => {
  const f = await open([bot("kite", "Kite")], { kite: () => page(
    says(1, "A table at the Café in Lisbon"), says(2, "明日のバスの時刻表"), says(3, "設定のパス"),
    says(4, "Here it is", { files: [{ name: "がくふ.pdf".normalize("NFD"), kind: "file" }] as never }),
  ) });
  await f.type("lisbon cafe");
  expect(f.found()).toEqual(["kite/m1"]);
  await f.type('"café in lisbon"');
  expect([f.found(), f.r.container.querySelector("mark")?.textContent]).toEqual([["kite/m1"], "Café in Lisbon"]);
  await f.type('"lisbon café"');
  expect(f.found()).toEqual([]);
  await f.type("バス");
  expect(f.found()).toEqual(["kite/m2"]);
  await act(async () => { fireEvent.click(f.r.getByText("Files")); });
  await f.type("がくふ");
  expect(f.found()).toEqual(["kite/m4/0"]);
});

test("a word that is in thousands of messages draws the first of them, and more as the person goes down", async () => {
  const f = await open([bot("kite", "Kite")], { kite: () => page(...Array.from({ length: 3_000 }, (_, n) => says(n, `note ${n}`))) });
  await f.type("note");
  expect(f.found()).toHaveLength(100);
  await f.key("ArrowUp");
  expect(f.r.container.querySelector("[aria-selected=true][data-find]")?.getAttribute("data-find")).toBe("kite/m2900");
  await f.key("ArrowDown");
  expect(f.found()).toHaveLength(200);
  await f.key("Enter");
  expect(f.went).toEqual([["kite", "m2899"]]);
});
