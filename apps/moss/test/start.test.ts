// The page both desktop apps open on (packages/plugin-sdk/src/ui/start): the quiet logo, the card, and the way it leaves.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DRAWN_BY_PROGRAM, drawnByChip, startConnection, startStill } from "@waifucave/moss-plugin-sdk/start";
import { startPage } from "@waifucave/moss-plugin-sdk/start/mark";
import { poseAt, WARP_MS } from "../../../packages/plugin-sdk/src/ui/start/warp";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const noop = () => {};
const actions = { retry: noop, settings: noop };
const repo = join(import.meta.dir, "../../..");
const place = () => document.body.appendChild(document.createElement("div"));
const card = (host: Element) => host.querySelector(".start-card")!;
beforeEach(() => { document.body.replaceChildren(); document.documentElement.removeAttribute("data-moss-paused"); });

test("the logo is in each window's own HTML, with no inline style and one place for it", () => {
  for (const [file, product] of [["apps/moss/src/window/index.html", "MOSS"], ["apps/desktop/src/core/index.html", "MOSS Code"]] as const) {
    const html = startPage(readFileSync(join(repo, file), "utf8"), product);
    expect(html).toContain('id="moss-start"');
    expect(html).toContain('href="start.css"');
    expect(html).not.toContain("<!-- start -->");
    expect(html).not.toMatch(/ style=/);
    const at = html.indexOf('<div id="moss-start"');
    // Small even without its stylesheet.
    expect(html.slice(at).match(/<svg [^>]*width="36" height="36"/g)?.length).toBe(2);
  }
  expect(() => startPage("<body></body>", "MOSS")).toThrow();
});

test("an app that is ready at once opens with no leaving, and nothing is left", () => {
  const host = place();
  startConnection(host, "MOSS", actions).stop(true);
  expect(host.isConnected).toBe(false);
});

test("the page says nothing at first; a long wait raises the card, and closing it keeps it away until the state changes; one with a way on can't be closed", async () => {
  const host = place();
  const start = startConnection(host, "MOSS Code", actions);
  expect(card(host).hasAttribute("data-up")).toBe(false);
  expect(host.textContent?.trim()).toBe("");
  await wait(3100);
  expect(card(host).hasAttribute("data-up")).toBe(true);
  expect(host.querySelector("h1")?.textContent).toBe("Still starting");
  const same = card(host);
  expect(host.querySelector<HTMLButtonElement>(".start-close")!.hidden).toBe(false);
  host.querySelector<HTMLButtonElement>(".start-close")!.click();
  expect(card(host).hasAttribute("data-up")).toBe(false);
  start.fail();
  start.fail();
  expect(card(host)).toBe(same);
  expect(card(host).hasAttribute("data-up")).toBe(true);
  expect(host.querySelector<HTMLButtonElement>(".start-close")!.hidden).toBe(true);
  start.stop();
  expect(host.isConnected).toBe(false);
}, 10_000);

test("any other message stands on the same card: a title, a sentence, its button and the other choices; told again it changes in place", () => {
  const host = place(), asked: string[] = [];
  const start = startConnection(host, "MOSS Code", { retry: noop, settings: (devices) => asked.push(devices ? "devices" : "settings") });
  const notice = { title: "MOSS Code needs an update", line: "You went back from 1.4.0.", action: { label: "Install", run: () => { asked.push("install"); } }, others: true };
  start.say(notice);
  const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>(".start-actions button"));
  expect([host.querySelector("h1")?.textContent, host.querySelector(".start-card p")?.textContent]).toEqual([notice.title, notice.line]);
  expect(buttons().map((b) => b.textContent)).toEqual(["Install", "Switch environment", "Open Settings"]);
  expect(buttons()[0]!.className).toBe("start-primary");
  for (const b of buttons()) b.click();
  expect(asked).toEqual(["install", "devices", "settings"]);
  // The same words again, with a button that now does something else.
  start.say({ ...notice, action: { label: "Install", run: () => { asked.push("later"); } } });
  buttons()[0]!.click();
  expect(asked.at(-1)).toBe("later");
  // What it says still holds: nothing on it puts it, and its button, away.
  expect(host.querySelector<HTMLButtonElement>(".start-close")!.hidden).toBe(true);
  start.say({ ...notice, line: "Still 1.4.0." });
  expect([card(host).hasAttribute("data-up"), host.querySelector(".start-card p")?.textContent]).toEqual([true, "Still 1.4.0."]);
  start.say({ title: "A newer MOSS Code is ready", line: "It waits.", action: { label: "Switch now", run: noop } });
  expect([card(host).hasAttribute("data-up"), buttons().map((b) => b.textContent)]).toEqual([true, ["Switch now"]]);
  // Nothing to say any more: the page waits as at first; and an engine that isn't there is said as ever.
  start.say(undefined);
  expect(host.dataset.phase).toBe("starting");
  start.fail("Not there.");
  start.fail("Not there, and why.");
  expect([host.dataset.phase, host.querySelector(".start-card p")?.textContent]).toEqual(["failed", "Not there, and why."]);
  start.stop();
});

test("an unreachable engine offers retry, environments and settings, and names the reason", () => {
  const host = place();
  const asked: string[] = [];
  const start = startConnection(host, "MOSS", {
    environment: () => "Studio", retry: () => asked.push("retry"), settings: (devices) => asked.push(devices ? "devices" : "settings"),
  });
  start.fail("The engine refused MOSS. Start MOSS again.");
  expect(host.querySelector('[role="status"] h1')?.textContent).toBe("Can’t reach Studio");
  expect(host.querySelector(".start-card p")?.textContent).toBe("The engine refused MOSS. Start MOSS again.");
  const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>(".start-actions button"));
  expect(buttons.map((b) => b.textContent)).toEqual(["Try again", "Switch environment", "Open Settings"]);
  for (const i of [1, 2, 0]) buttons[i]!.click();
  expect(asked).toEqual(["devices", "settings", "retry"]);
  // Trying again takes the card down and the light goes on.
  expect(card(host).hasAttribute("data-up")).toBe(false);
  expect(host.dataset.phase).toBe("starting");
  start.stop();
});

test("the page leaves once: the app has every press from the start, and nothing is left after it", async () => {
  const host = place();
  const start = startConnection(host, "MOSS", actions);
  await wait(240);
  start.stop(true);
  expect(host.hasAttribute("data-leaving")).toBe(true);
  expect(host.querySelector(".start-drag")).toBeNull();
  await wait(WARP_MS + 300);
  expect(host.isConnected).toBe(false);
}, 10_000);

test("with no graphics chip the logo fades into the app: nothing bends the window", async () => {
  // The window's graphics are this row's own, whatever another file's row left in place.
  const canvas = HTMLCanvasElement.prototype, before = canvas.getContext;
  const drawnBy = (name: string | null) => {
    canvas.getContext = (() => name === null ? null : { getExtension: (e: string) => (e === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: 1 } : null), getParameter: () => name }) as never;
    return drawnByChip(true);
  };
  try {
    expect(drawnBy("ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)")).toBe(true);
    expect(drawnBy("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)")).toBe(false);
    // A computer without a chip can give no WebGL at all when a slow one is ruled out.
    expect(drawnBy(null)).toBe(false);
  } finally { canvas.getContext = before; }
  for (const program of ["ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)", "llvmpipe (LLVM 19.1.1, 256 bits)", "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)", "Apple Software Renderer"]) expect([program, DRAWN_BY_PROGRAM.test(program)]).toEqual([program, true]);
  for (const chip of ["ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)", "ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)", "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11)"]) expect([chip, DRAWN_BY_PROGRAM.test(chip)]).toEqual([chip, false]);
  const host = place();
  const start = startConnection(host, "MOSS Code", actions);
  await wait(240);
  start.stop(true);
  expect(host.querySelector(".start-bend, .start-light")).toBeNull();
  await wait(700);
  expect(host.isConnected).toBe(false);
}, 10_000);

test("a window that is put away ends the leaving at once", async () => {
  const host = place();
  const start = startConnection(host, "MOSS", actions);
  await wait(240);
  start.stop(true);
  expect(host.isConnected).toBe(true);
  document.documentElement.setAttribute("data-moss-paused", "");
  document.dispatchEvent(new Event("moss:visibilitychange"));
  expect(host.isConnected).toBe(false);
});

test("where a canvas can't be drawn the page still leaves", async () => {
  const real = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = (() => ({ createImageData: () => undefined })) as never;
  try {
    const host = place();
    const start = startConnection(host, "MOSS", actions);
    await wait(240);
    start.stop(true);
    await wait(WARP_MS + 300);
    expect(host.isConnected).toBe(false);
  } finally { HTMLCanvasElement.prototype.getContext = real; }
}, 10_000);

test("the ring starts after the gold, ends past the corners and has nothing left to draw", () => {
  expect(poseAt(350, 500)).toMatchObject({ gold: 1, ring: 0, bend: 0, light: 0 });
  const end = poseAt(WARP_MS, 500);
  expect(end.radius - 70).toBeGreaterThanOrEqual(500);
  expect(end.bend).toBeCloseTo(0);
  expect(end.light).toBeCloseTo(0);
});

test("the light rests while the window is away, and with reduced motion", () => {
  const css = readFileSync(join(repo, "packages/plugin-sdk/src/ui/start/start.css"), "utf8");
  expect(css).toContain(":root[data-moss-paused] .start-grey { animation-play-state:paused!important; }");
  const moving = css.slice(css.indexOf("@media (prefers-reduced-motion:no-preference)"));
  expect(css.indexOf("infinite")).toBeGreaterThan(css.length - moving.length);
  // Between 11 and 17 %, in twenty-eight steps a way: enough to look smooth, far fewer than the screen's own rate.
  const breathe = /@keyframes start-breathe \{ (.*) \}\n/.exec(css)![1]!;
  expect([...breathe.matchAll(/opacity:(\.\d+)/g)].map((m) => Number(m[1]))).toEqual([.11, .1177, .14, .1623, .17]);
  expect(css).toContain("animation:start-breathe 1.4s steps(7) infinite alternate;");
  const host = place();
  startStill(host, "MOSS", "failed", "Studio")();
  expect(host.childElementCount).toBe(0);
});

test("a reason that changes while the page says why is the one it says", () => {
  const host = place();
  const start = startConnection(host, "MOSS", actions);
  start.fail("MOSS is still starting. Give it a moment.");
  start.fail("MOSS hasn't started.");
  expect(card(host).textContent).toContain("MOSS hasn't started.");
  expect(card(host).textContent).not.toContain("still starting");
  start.stop();
});
