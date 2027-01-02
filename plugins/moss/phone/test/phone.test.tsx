// The phones' page: the avatar plugin's own part and a renderer, moved by what the app says, with nothing asked of an engine.
import { act, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import type { EntryProps } from "@waifucave/moss-plugin-sdk";
import { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef } from "react";
import { Calm } from "../calm";
import { FigurePage, type Heard } from "../figure";
import { RENDERERS } from "../engine";

afterEach(() => { cleanup(); document.body.replaceChildren(); document.documentElement.removeAttribute("data-moss-paused"); });
const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 5)); });

/** Draws nothing: keeps what it is handed, and says its model's names as a renderer does once the model is read, and, where it is asked, which cells it draws
 *  in. `blank`: nothing is drawn yet, though the model is read and its place known; `draws` is its first picture. */
function page(o: { fails?: true | "said"; blank?: true } = {}) {
  let draws = (): void => {};
  const seen: { props: Record<string, unknown>[]; cues: unknown[]; speech: unknown[] } = { props: [], cues: [], speech: [] }, said: Heard[] = [];
  function Fake({ props }: EntryProps<{ mount?: string }>) {
    const api = usePluginApi(), mount = (props as { mount?: string }).mount;
    const latest = useRef(props);
    latest.current = props;
    seen.props.push(props as Record<string, unknown>);
    useEffect(() => {
      const off = api.points.onMessage("moss.character.renderer", (m) => {
        const v = m.value as { mount?: string; cue?: unknown; ask?: string };
        if (v.mount !== mount) return;
        if (v.cue !== undefined) seen.cues.push(v.cue);
      });
      const voice = api.points.onMessage("moss.voice.speech", (m) => { seen.speech.push(m.value); });
      if (o.fails === "said") setTimeout(() => void api.points.send("moss.character.renderer", { mount, failed: "it is too large" }), 1);
      const shape = (cells: string) => { if ((latest.current as { shape?: boolean }).shape === true) void api.points.send("moss.character.renderer", { mount, shape: { columns: 2, rows: 2, cells } }); };
      draws = () => shape("0110");
      if (o.fails === undefined) setTimeout(() => {
        void api.points.send("moss.character.renderer", { mount, names: { expressions: ["neutral", "focused", "happy"], motions: [], outfits: [] }, box: { canvas: { width: 64, height: 64 }, figure: { x: 4, y: 4, width: 50, height: 60 } } });
        shape(o.blank === true ? "0000" : "0110");
      }, 1);
      return () => { off(); voice(); };
    }, [api, mount]);
    return null;
  }
  const at = document.body.appendChild(document.createElement("div"));
  const p = new FigurePage(at, Object.fromEntries(RENDERERS.map((r) => [r.plugin, { [r.component]: Fake }])) as never, (m) => said.push(m));
  const tell = async (m: unknown) => { await act(async () => { p.hear(JSON.stringify(m)); }); await settle(); };
  return { tell, seen, said, draws: () => act(async () => draws()) };
}
const START = { type: "start", bot: "juniper", name: "Fox", src: "/c/fox.model3.json", about: { format: "live2d" }, language: "ja", mood: "idle" };

describe("the phones' page", () => {
  test("draws the character it is told of and says that it stands", async () => {
    const p = page();
    await p.tell(START);
    expect(p.seen.props.at(-1)).toMatchObject({ src: "/c/fox.model3.json", format: "live2d", bot: "juniper", credit: "never", textureBudget: 64 });
    // (Her still picture is drawn by a computer: a phone draws no second one beside her.)
    expect(p.seen.props.some((x) => x.picture !== undefined) || new Set(p.seen.props.map((x) => x.mount)).size > 1).toBe(false);
    // (Two frames after she is drawn: however slow this machine's frames are.)
    for (let i = 0; i < 200 && p.said.length === 0; i++) await settle();
    expect(p.said).toEqual([{ type: "stands", stands: true }]);
  });
  test("says that she stands only once something of her is drawn, not once her model is read: until then the app keeps what stood there", async () => {
    const p = page({ blank: true });
    await p.tell(START);
    // (The model is read and its place is known; its first picture takes its time.)
    for (let i = 0; i < 10; i++) await settle();
    expect(p.said).toEqual([]);
    await p.draws();
    for (let i = 0; i < 200 && p.said.length === 0; i++) await settle();
    expect(p.said).toEqual([{ type: "stands", stands: true }]);
    // And her renderer isn't asked any more which cells she is drawn in: that read stops the page for a moment.
    expect("shape" in p.seen.props.at(-1)!).toBe(false);
  });
  test("frames her face where her pack says it is", async () => {
    const p = page(), face = { x: 0.5, y: 0.2, width: 0.3 };
    await p.tell({ ...START, about: { format: "live2d", face } });
    expect(p.seen.props.at(-1)).toMatchObject({ face });
  });
  test("wears what her pack says for a state", async () => {
    const p = page();
    await p.tell({ ...START, about: { format: "live2d", states: { working: { expression: "happy" } } } });
    await p.tell({ type: "mood", mood: "working" });
    expect(p.seen.cues).toContainEqual({ type: "expression", name: "happy" });
  });
  test("does what the bot does: the mood of its face plays the expression the model has for it", async () => {
    const p = page();
    await p.tell(START);
    await p.tell({ type: "mood", mood: "working" });
    expect(p.seen.cues).toContainEqual({ type: "expression", name: "focused" });
    await p.tell({ type: "mood", mood: "done" });
    expect(p.seen.cues).toContainEqual({ type: "expression", name: "happy" });
  });
  test("hears the voice's loudness as that bot's", async () => {
    const p = page(), frames = [{ t: 1, rms: 0.4, centroid: 900 }];
    await p.tell(START);
    await p.tell({ type: "speech", frames });
    await p.tell({ type: "speech", cut: true });
    expect(p.seen.speech).toEqual([{ bot: "juniper", frames }, { bot: "juniper", frames: [], cut: true }]);
  });
  test("stops where nobody sees her, and goes on after", async () => {
    const p = page();
    await p.tell({ ...START, paused: true });
    expect(document.documentElement.hasAttribute("data-moss-paused")).toBe(true);
    await p.tell({ type: "paused", paused: false });
    expect(document.documentElement.hasAttribute("data-moss-paused")).toBe(false);
  });
  test("stands still where less motion is asked for, from the start and as it changes, and is still told what to look like", async () => {
    const p = page(), still = () => p.seen.props.at(-1)!.reducedMotion === true;
    await p.tell({ ...START, calm: true });
    expect([still(), document.documentElement.hasAttribute("data-moss-paused")]).toEqual([true, false]);
    p.seen.cues.length = 0;
    await p.tell({ type: "mood", mood: "working" });
    expect(p.seen.cues.length).toBeGreaterThan(0);
    await p.tell({ type: "calm", calm: false });
    expect(still()).toBe(false);
    await p.tell({ type: "calm", calm: true });
    expect(still()).toBe(true);
  });
  test("takes the app's word for less motion, whatever its web view answers", () => {
    // (Android's went on answering "less" after the person had asked for motion again.)
    const w = { matchMedia: (media: string) => ({ media, matches: true, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList };
    const calm = new Calm(w), less = w.matchMedia("(prefers-reduced-motion: reduce)");
    let heard = 0;
    less.addEventListener("change", () => { heard++; });
    const answers = [less.matches];
    for (const told of [true, false]) { calm.tell(told); answers.push(less.matches); }
    expect([answers, heard, w.matchMedia("(prefers-color-scheme: dark)").matches]).toEqual([[false, true, false], 2, true]);
  });
  test("holds her pose while it is told to, and goes on after, unless nobody sees her", async () => {
    const p = page(), stopped = () => document.documentElement.hasAttribute("data-moss-paused");
    await p.tell(START);
    await p.tell({ type: "hold", on: true });
    expect(stopped()).toBe(true);
    await p.tell({ type: "paused", paused: true });
    await p.tell({ type: "hold", on: false });
    expect(stopped()).toBe(true);
    await p.tell({ type: "paused", paused: false });
    expect(stopped()).toBe(false);
  });
  test("copies what stands for a second place while one shows her, and not where she rests", async () => {
    const p = page(), at = document.body.lastElementChild as HTMLElement;
    const small = () => p.said.filter((m) => m.type === "small").length;
    // (This page draws no pictures: a canvas that has some pixels, and one's bytes.)
    const kept = [HTMLCanvasElement.prototype.getContext, HTMLCanvasElement.prototype.toDataURL, at.getBoundingClientRect] as const;
    let alpha = 255;
    HTMLCanvasElement.prototype.getContext = (() => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(120 * 120 * 4).fill(alpha) }) })) as never;
    HTMLCanvasElement.prototype.toDataURL = () => "data:image/webp;base64,AAAA";
    at.getBoundingClientRect = () => ({ left: 0, top: 0, width: 64, height: 64 }) as DOMRect;
    const waits = () => act(async () => { await new Promise((r) => setTimeout(r, 350)); });
    try {
      await p.tell(START);
      await waits();
      expect(small()).toBe(0);
      await p.tell({ type: "small", on: true });
      await waits();
      expect(p.said.find((m) => m.type === "small")).toMatchObject({ picture: "data:image/webp;base64,AAAA" });
      await p.tell({ type: "paused", paused: true });
      const rests = small();
      await waits();
      expect(small()).toBe(rests);
      await p.tell({ type: "paused", paused: false });
      await waits();
      expect(small()).toBeGreaterThan(rests);
      // Nothing drawn: no empty picture is told.
      alpha = 0;
      await settle();
      const empty = small();
      await waits();
      expect(small()).toBe(empty);
      alpha = 255;
      await p.tell({ type: "small", on: false });
      const off = small();
      await waits();
      expect(small()).toBe(off);
    } finally { [HTMLCanvasElement.prototype.getContext, HTMLCanvasElement.prototype.toDataURL] = [kept[0], kept[1]]; at.getBoundingClientRect = kept[2]; }
  });
  test("never says that one stands whose model can't be drawn, or whose format has no renderer here", async () => {
    const p = page({ fails: true });
    await p.tell(START);
    expect(p.said).toEqual([]);
    const r = page({ fails: "said" });
    await r.tell(START);
    expect(r.said).toEqual([{ type: "stands", stands: false }]);
    const q = page();
    await q.tell({ ...START, about: { format: "spine" } });
    expect(q.said).toEqual([{ type: "stands", stands: false }]);
  });
});
