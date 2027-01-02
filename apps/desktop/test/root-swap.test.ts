// The window while its document loads again (a plugin put in, switched on or off): the core's root keeps the old one on the screen until the new one stands
// there with all it shows, and then changes them once.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const consoleError = console.error;
console.error = (...args: unknown[]) => {
  if (!/Iframe page loading is disabled/.test(String(args[0]))) consoleError(...args);
};
GlobalRegistrator.register({ settings: { navigation: { disableChildFrameNavigation: true } } });
afterAll(async () => {
  await GlobalRegistrator.unregister();
  console.error = consoleError;
});

test("a stopped shell keeps its reload button through a registry update, until a fresh document is requested", async () => {
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(readFileSync(join(import.meta.dir, "../src/core/index.html"), "utf8"))![1]!;
  let tell: (m: unknown) => void = () => {};
  let url = "about:blank?first";
  const w = window as unknown as Record<string, unknown>;
  w.mossLayer = {
    describe: async () => ({ mount: "root", spot: "app.root", tokens: {}, context: { os: "linux", material: "none" } }),
    resolve: async () => ({ items: [{ kind: "frame", mount: "shell", url, ref: "shell", layer: "moss" }] }),
    onMessage: (cb: typeof tell) => { tell = cb; },
    reload: async () => (url = "about:blank?fresh"),
  };
  w.mossRoot = { call: async () => ({ notices: [] }) };
  const settle = () => new Promise((done) => setTimeout(done, 0));
  await import(`../src/core/root${"?stopped"}`);
  await settle();
  tell({ type: "child-gone", child: "shell" });
  tell({ type: "respot" });
  await settle();
  expect(document.querySelector("#moss-stage iframe")).toBeNull();
  expect(document.getElementById("moss-focus-stop")!.tabIndex).toBe(0);
  expect(document.querySelector(".start-card[data-up] h1")?.textContent).toBeTruthy();
  document.querySelector<HTMLButtonElement>(".start-card .start-primary")!.click();
  await settle();
  expect(document.querySelector<HTMLIFrameElement>("#moss-stage iframe")!.src).toBe("about:blank?fresh");
  // The card goes with what it said, and the page with the shell's first picture.
  expect(document.querySelector(".start-card[data-up]")).toBeNull();
  tell({ type: "child-size", child: "shell" });
  await new Promise((done) => setTimeout(done, 700));
  expect(document.querySelector(".start-card")).toBeNull();
});

test("a release MOSS Code has to be on stands with its reason, its command and Install, and nothing on the card takes them away", async () => {
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(readFileSync(join(import.meta.dir, "../src/core/index.html"), "utf8"))![1]!;
  const calls: string[] = [], w = window as unknown as Record<string, unknown>;
  w.mossLayer = {
    describe: async () => ({ mount: "root", spot: "app.root", tokens: {}, context: { os: "linux", material: "none" } }),
    resolve: async () => ({ items: [] }), onMessage: () => undefined, reload: async () => undefined,
  };
  w.mossRoot = { call: async (method: string) => { calls.push(method); return method === "registry.state" ? { notices: [], pending: true, release: { kind: "cannot", way: "back", needs: "1.4.0", from: "1.4.0", command: "moss-core engine reset" } } : { notices: [] }; } };
  await import(`../src/core/root${"?release"}`);
  await new Promise((done) => setTimeout(done, 0));
  const card = document.querySelector(".start-card[data-up]")!, said = card.querySelector("p")!.textContent;
  const buttons = [...card.querySelectorAll<HTMLButtonElement>(".start-actions button")];
  expect(buttons).toHaveLength(1);
  buttons[0]!.click();
  expect(calls).toContain("release.install");
  expect(card.querySelector("p")!.textContent).toBe(said);
});

test("the old document stays until the new one has drawn, a second load takes the first's place unseen, and an overdue one waits only for its load", async () => {
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(readFileSync(join(import.meta.dir, "../src/core/index.html"), "utf8"))![1]!;
  let tell: (m: unknown) => void = () => undefined;
  const w = window as unknown as Record<string, unknown>;
  w.mossLayer = {
    describe: async () => ({ mount: "m", pluginId: "p", entryId: "e", spot: "app.root", props: {}, tokens: {}, css: [], context: { os: "linux", safeMode: false, material: "none", window: { narrow: false } }, strings: { lang: "en", strings: {} } }),
    resolve: async () => ({ items: [{ kind: "frame", mount: "m-1", url: "about:blank?first", ref: "moss/shell", layer: "moss" }] }),
    onMessage: (cb: typeof tell) => { tell = cb; }, rectReply: () => undefined, reload: async () => undefined,
  };
  w.mossRoot = { frameMetrics: () => undefined, command: () => undefined, call: async (name: string) => (name === "notices.list" ? { notices: [] } : name === "plugins.list" ? { plugins: [] } : {}) };
  await import(`../src/core/root${"?swap"}`);
  await new Promise((r) => setTimeout(r, 100));
  /** The window's frames, the one a person sees first with no mark. */
  const frames = () => [...document.querySelectorAll<HTMLIFrameElement>("#moss-stage iframe")].map((f) => `${f.src.split("?")[1]}${Number(f.style.opacity || 1) < 0.01 ? " unseen" : ""}${f.inert ? " inert" : ""}`);
  const again = (name: string) => tell({ type: "child-reload", child: "m-1", url: `about:blank?${name}` });
  expect(frames()).toEqual(["first"]);
  again("second");
  tell({ type: "child-size", child: "m-1", height: 820 });
  expect(frames()).toEqual(["first inert", "second unseen inert"]);
  again("third");
  expect(frames()).toEqual(["first inert", "third unseen inert"]);
  /** What the root said to a frame on its way, and that frame's answer. */
  const said: unknown[] = [];
  const coming = () => {
    const f = document.querySelector<HTMLIFrameElement>("#moss-stage iframe[data-moss-pending]")!, inner = { postMessage: (m: unknown) => said.push(m) };
    Object.defineProperty(f, "contentWindow", { configurable: true, value: inner });
    return { frame: f, has: (source: unknown = inner, data = "moss:taken") => { const e = new Event("message"); Object.assign(e, { data, source }); window.dispatchEvent(e); } };
  };
  // It takes the keyboard before the old one goes: only at its own word, or after a second without it.
  const third = coming();
  tell({ type: "child-drawn", child: "m-1" });
  expect([frames(), said, third.frame.style.pointerEvents]).toEqual([["first inert", "third unseen"], ["moss:keyboard"], "none"]);
  third.has({});
  expect(frames()).toEqual(["first inert", "third unseen"]);
  // Not yet, for longer than a second: it waits as long as it hears so. Then the root moves the focus, and says so.
  for (let i = 0; i < 6; i++) { third.has(undefined, "moss:wait"); await new Promise((r) => setTimeout(r, 200)); }
  expect([frames(), said, document.activeElement === third.frame]).toEqual([["first inert", "third unseen"], ["moss:keyboard"], false]);
  third.has(undefined, "moss:now");
  expect([frames(), said, document.activeElement === third.frame]).toEqual([["first inert", "third unseen"], ["moss:keyboard", "moss:yours"], true]);
  third.has();
  expect([frames(), third.frame.style.pointerEvents, document.activeElement === third.frame]).toEqual([["third"], "", true]);
  // Overdue: not before it has loaded (it would be a blank page). (The one with the keyboard makes itself inert, all but a field being typed in: its own document does.)
  again("fourth");
  coming();
  tell({ type: "child-drawn", child: "m-1", late: true });
  expect(frames()).toEqual(["third", "fourth unseen inert"]);
  document.querySelector("#moss-stage iframe[data-moss-pending]")!.dispatchEvent(new Event("load"));
  expect(frames()).toEqual(["third", "fourth unseen"]);
  await new Promise((r) => setTimeout(r, 1_100));
  expect(frames()).toEqual(["fourth"]);
  // Loaded again while one is being given the keyboard: that one goes, the next has a change of its own.
  again("fifth");
  const fifth = coming();
  tell({ type: "child-drawn", child: "m-1" });
  again("sixth");
  fifth.has();
  expect(frames()).toEqual(["fourth", "sixth unseen inert"]);
  const sixth = coming();
  tell({ type: "child-drawn", child: "m-1" });
  sixth.has();
  expect(frames()).toEqual(["sixth"]);
  // The person is somewhere else (one of the core's cards): the keyboard stays there, and the change waits for nothing.
  const card = document.body.appendChild(document.createElement("button"));
  card.focus();
  again("seventh");
  expect(frames()).toEqual(["sixth inert", "seventh unseen inert"]);
  coming();
  tell({ type: "child-drawn", child: "m-1" });
  expect([frames(), document.activeElement === card, said.at(-1)]).toEqual([["seventh"], true, "moss:here"]);
});

test("a shell whose page is gone is replaced at once: nothing of the one that stopped stays on the screen until the new one has drawn", async () => {
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(readFileSync(join(import.meta.dir, "../src/core/index.html"), "utf8"))![1]!;
  let tell: (m: unknown) => void = () => {};
  const w = window as unknown as Record<string, unknown>;
  w.mossLayer = {
    describe: async () => ({ mount: "root", spot: "app.root", tokens: {}, context: { os: "linux", material: "none" } }),
    resolve: async () => ({ items: [{ kind: "frame", mount: "shell", url: "about:blank?first", ref: "moss/shell", layer: "moss" }] }),
    onMessage: (cb: typeof tell) => { tell = cb; },
  };
  w.mossRoot = { call: async () => ({ notices: [] }) };
  await import(`../src/core/root${"?gone"}`);
  await new Promise((done) => setTimeout(done, 20));
  tell({ type: "child-reload", child: "shell", url: "about:blank?fresh", gone: true });
  const frames = [...document.querySelectorAll<HTMLIFrameElement>("#moss-stage iframe")];
  expect(frames.map((f) => [f.src, f.inert, f.style.opacity, f.dataset.mossMount])).toEqual([["about:blank?fresh", false, "", "shell"]]);
});
