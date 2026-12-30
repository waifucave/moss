// While a card waits nothing in the root may be drawn over the shell's frame (`#moss-stage > iframe`). The browser's verdict on
// whether a sealed button is visible (IntersectionObserver v2) is conservative: anything over a frame makes everything inside it
// "not visible", so one corner pill over the shell refused every sealed card's Approve and Deny while a notice was showing.
// Under happy-dom there is no layout, so the rows read what decides the layout: which elements of the root document are taken out
// of the flow (root.css, index.html) and when the root draws the one that is allowed to be (the drag strip, root.ts). The real
// geometry is checked by the acceptance cards unit, with a notice present (scripts/acceptance).
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (file: string) => readFileSync(join(import.meta.dir, "../src/core", file), "utf8");
const css = read("root.css").replace(/\/\*[\s\S]*?\*\//g, "");
const html = read("index.html");

/** The declarations the sheet gives one selector exactly (every rule whose selector list names it, in order). */
function declarations(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1]!.split(",").some((s) => s.trim() === selector)) continue;
    for (const d of m[2]!.split(";")) {
      const i = d.indexOf(":");
      if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim();
    }
  }
  return out;
}

const OUT_OF_FLOW = /^(fixed|absolute|sticky)$/;
const bodyIds = [...(/<body>([\s\S]*)<\/body>/.exec(html)?.[1] ?? "").matchAll(/<div id="([^"]+)"/g)].map((m) => m[1]!);

describe("what the root document draws beside the shell's frame", () => {
  test("one of the core's pages veils the window, and the bell over it is as faint as what lies under the veil", () => {
    const shows = /Canvas (\d+)%/.exec(declarations("#moss-page").background!)![1]!;
    const bell = /#moss-main:has\(> #moss-page:not\(\[hidden\], \[data-aside\]\)\) ~ #moss-notices\[data-floating\] > \.moss-notices__pill[^{]*\{ opacity: ([\d.]+); \}/.exec(css)?.[1];
    expect(Number(bell)).toBeCloseTo(1 - Number(shows) / 100);
  });

  test("every element the root document holds is in the flow, except the four that cannot cover a card in a showing shell", () => {
    expect(bodyIds).toContain("moss-stage");
    // Why each of these may be out of the flow; a new overlay is not on this list and fails here.
    const allowed: Record<string, string> = {
      "moss-page": "the core's own dialog: a modal over the window by design, and steps aside (display: none) while a card waits",
      "moss-drag": "the drag strip: off while the shell's frame shows with no page or with the page stepped aside for a card, on only while a page is open over the frame (root.ts syncDrag, checked below)",
      "moss-focus-stop": "no box at all",
      "moss-dim": "what dims the window under the person's own card: off (display: none) while a session's card stands in a window (own-change.ts dimsUnderOwnCard)",
    };
    const loose = bodyIds.filter((id) => id !== "moss-stage" && OUT_OF_FLOW.test(declarations(`#${id}`).position ?? "")).filter((id) => allowed[id] === undefined);
    expect(loose).toEqual([]);
    expect(declarations("#moss-page").position).toMatch(OUT_OF_FLOW);
    expect(declarations("#moss-page[data-aside]").display ?? declarations("#moss-page[hidden], #moss-page[data-aside]").display).toBe("none");
    expect(declarations("#moss-dim[hidden]").display).toBe("none");
    expect(declarations("#moss-focus-stop")).toMatchObject({ width: "0", height: "0" });
  });

  test("no root element but the allow-listed ones is positioned out of the flow or stacked (z-index, transform, filter, opacity, isolation, will-change)", () => {
    // Anything stacked in the root document can make the browser's occlusion test read the shell's sealed buttons as not visible
    // (the Notices strip with `position: relative; z-index: 11` did, on Windows). The banners are in the flow and show only when set.
    const stackers = ["position", "z-index", "transform", "filter", "backdrop-filter", "opacity", "isolation", "will-change", "mix-blend-mode", "contain"];
    const allowedStacked = new Set(["moss-page", "moss-drag", "moss-focus-stop", "moss-dim", "moss-banner", "moss-release"]);
    const found = bodyIds
      .filter((id) => !allowedStacked.has(id))
      .flatMap((id) => Object.entries(declarations(`#${id}`)).filter(([k, v]) => stackers.includes(k) && !(k === "position" && (v === "static" || v === "relative")) && !(k === "opacity" && v === "1")).map(([k, v]) => `#${id} ${k}: ${v}`));
    expect(found).toEqual([]);
    // A positioned root element is fine only without a z-index (it makes no stacking context): the stage and the main area.
    for (const id of bodyIds) if (!allowedStacked.has(id)) expect(declarations(`#${id}`)["z-index"]).toBeUndefined();
  });

  test("notices stay in flow by default and float only with explicit clearance from main", () => {
    for (const sel of ["#moss-notices", ".moss-notices__pill", ".moss-notices__panel"]) {
      expect(`${sel}: ${declarations(sel).position ?? "static"}`).not.toMatch(/: (fixed|absolute|sticky)$/);
    }
    expect(declarations("#moss-notices").flex).toBe("none");
    const strip = declarations("#moss-notices");
    expect(strip.background).toBeUndefined();
    expect(strip["border-top"]).toBeUndefined();
    expect(declarations("#moss-notices[data-floating]")).toMatchObject({ position: "fixed", "pointer-events": "none" });
    // In the window's first row and over the drag strip, which would take its press while a core page is open.
    expect(declarations("#moss-notices[data-floating]").top).toContain("--moss-stage-top");
    expect(Number(declarations("#moss-notices[data-floating]")["z-index"])).toBeGreaterThan(Number(declarations("#moss-drag")["z-index"]));
    // After the sidebar's button and the two to the place before and after; a session's own window hasn't those two.
    expect(declarations("#moss-notices[data-floating]").left).toContain("+ 88px");
    expect(declarations(":root[data-one-session] #moss-notices[data-floating]").left).toContain("+ 32px");
    // The action and list never move out of their host, even while the host floats.
    expect(declarations(".moss-notices__pill")["pointer-events"]).toBe("auto");
    expect(declarations(".moss-notices__panel")["pointer-events"]).toBe("auto");
    expect(declarations(".moss-notices__pill")["backdrop-filter"]).toBeUndefined();
    expect(declarations(".moss-notices__panel")["backdrop-filter"]).toBeUndefined();
    expect(strip.position ?? "static").toBe("static");
    expect(strip["z-index"]).toBeUndefined();
    // The core's page covers the main area (the stage) and not the strip: the page lives inside #moss-main, the strip outside it.
    expect(html).toMatch(/<div id="moss-main">\s*<div id="moss-stage"><\/div>\s*<div id="moss-page" hidden><\/div>\s*<\/div>/);
    expect(declarations("#moss-main").position).toBe("relative");
    expect(declarations("#moss-main")["z-index"]).toBeUndefined();
    expect(html.indexOf('id="moss-notices"')).toBeGreaterThan(html.indexOf('id="moss-stage"'));
    // The stage is the one part of the column that grows, and may shrink to nothing for the strip.
    expect(declarations("#moss-stage")).toMatchObject({ flex: "1", "min-height": "0" });
    expect(declarations("body")["flex-direction"]).toBe("column");
    expect(declarations("body").display).toBe("flex");
  });

  test("the banners are in the flow too, and nothing in the stage's frame rule takes the frame out of the stage", () => {
    for (const id of ["moss-banner", "moss-release"]) expect(`${id}: ${declarations(`#${id}`).position}`).not.toMatch(/: (fixed|absolute|sticky)$/);
    expect(declarations("#moss-stage").position).toBe("relative");
    expect(declarations("#moss-stage > iframe")).toMatchObject({ position: "absolute", inset: "0" });
  });
});

// happy-dom does not load a frame's page and says so on the console for the one about:blank frame this row mounts; that line is not news.
const consoleError = console.error;
console.error = (...args: unknown[]) => {
  if (!/Iframe page loading is disabled/.test(String(args[0]))) consoleError(...args);
};
GlobalRegistrator.register();
afterAll(async () => {
  await GlobalRegistrator.unregister();
  console.error = consoleError;
});

describe("the drag strip, the one fixed element, is off wherever the shell's frame is showing", () => {
  const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

  test("with the frame showing and no page: off; with a page open over it: on (the page covers the frame by design); the page steps aside for a card: off again", async () => {
    document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!;
    for (const id of bodyIds) expect(document.getElementById(id)).not.toBeNull();
    let onMessage: ((m: unknown) => void) | undefined;
    const row = { id: "n-1", kind: "k", text: "a notice", first: 1, at: 1_000, count: 1, seen: false };
    const w = window as unknown as Record<string, unknown>;
    w.mossLayer = {
      describe: async () => ({ mount: "m", pluginId: "p", entryId: "e", spot: "app.root", props: {}, tokens: {}, css: [], context: { os: "linux", safeMode: false, material: "none", window: { narrow: false } }, strings: { lang: "en", strings: {} } }),
      resolve: async () => ({ items: [{ kind: "frame", mount: "m-1", url: "about:blank", ref: "moss/shell", layer: "moss" }] }),
      onMessage: (cb: (m: unknown) => void) => { onMessage = cb; },
      rectReply: () => undefined,
      reload: async () => undefined,
    };
    w.mossRoot = {
      frameMetrics: () => undefined,
      command: () => undefined,
      call: async (name: string) => (name === "notices.list" ? { notices: [row] } : name === "plugins.list" ? { plugins: [] } : {}),
    };
    await import("../src/core/root");
    await wait(100);
    const drag = document.getElementById("moss-drag") as HTMLElement;
    const pageHost = document.getElementById("moss-page") as HTMLElement;
    expect(document.querySelector("#moss-stage iframe")).not.toBeNull();
    // A notice is showing, in the flow below the stage (the pill is drawn into its own strip).
    expect(document.getElementById("moss-notices")!.hidden).toBe(false);
    expect(document.getElementById("moss-stage")!.contains(document.getElementById("moss-notices"))).toBe(false);
    expect(drag.hidden).toBe(true);

    onMessage!({ type: "core-page", page: "plugins" });
    await wait();
    expect(drag.hidden).toBe(false);
    // With the core's page open the pill is still there and outside the page's box: the page sits in #moss-main, the strip after it.
    const strip = document.getElementById("moss-notices")!;
    expect(strip.hidden).toBe(false);
    expect(pageHost.hidden).toBe(false);
    expect(pageHost.parentElement?.id).toBe("moss-main");
    expect(pageHost.contains(strip)).toBe(false);
    expect(strip.parentElement).toBe(document.body);
    expect(strip.querySelector("button")).not.toBeNull();
    expect(strip.hasAttribute("data-floating")).toBe(false);
    onMessage!({ type: "core-notices-placement", floating: true });
    expect(strip.hasAttribute("data-floating")).toBe(true);
    onMessage!({ type: "core-notices-placement", floating: false });
    expect(strip.hasAttribute("data-floating")).toBe(false);
    // A list that was open is shut with it, and doesn't come back by itself.
    onMessage!({ type: "core-notices-placement", floating: true });
    strip.querySelector<HTMLElement>("[data-notices-row]")!.click();
    expect(strip.querySelector("[data-notices-list]")).not.toBeNull();
    onMessage!({ type: "core-notices-placement", floating: false });
    expect(strip.querySelector("[data-notices-list]")).toBeNull();
    // MOSS's own shell draws the bell inside its frame meanwhile: the root takes no room for one, so nothing in the window moves.
    expect(strip.hasAttribute("data-in-shell")).toBe(true);
    expect(declarations("#moss-notices[data-in-shell]").display).toBe("none");
    onMessage!({ type: "core-notices-placement", floating: true });
    expect([strip.hasAttribute("data-floating"), strip.hasAttribute("data-in-shell")]).toEqual([true, false]);
    // Another shell has no bell of its own: the root's stays, in the flow under the stage.
    const shell = document.querySelector<HTMLElement>("#moss-stage iframe")!;
    shell.dataset.mossLayer = "other-shell";
    onMessage!({ type: "core-notices-placement", floating: false });
    expect([strip.hasAttribute("data-floating"), strip.hasAttribute("data-in-shell")]).toEqual([false, false]);
    shell.dataset.mossLayer = "moss";
    onMessage!({ type: "core-notices-placement", floating: false });

    // The person's own card stands over the window: it is dimmed under it, over the frame, and clear again when the card is gone.
    const dim = document.getElementById("moss-dim")!;
    expect(dim.hidden).toBe(true);
    onMessage!({ type: "core-dim", on: true });
    expect(dim.hidden).toBe(false);
    expect(Number(declarations("#moss-dim")["z-index"])).toBeGreaterThan(Number(declarations("#moss-drag")["z-index"]));
    onMessage!({ type: "core-dim", on: false });
    expect(dim.hidden).toBe(true);

    onMessage!({ type: "core-page-aside", aside: true });
    await wait();
    expect(pageHost.dataset.aside).toBe("yes");
    expect(drag.hidden).toBe(true);

    onMessage!({ type: "core-page-aside", aside: false });
    await wait();
    expect(drag.hidden).toBe(false);
    onMessage!({ type: "core-page", page: null });
    await wait();
    expect(drag.hidden).toBe(true);
  });
});
