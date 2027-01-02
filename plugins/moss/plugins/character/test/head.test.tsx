// When a bot's character takes the place of its face, in MOSS's window and on the phones: once something of it is really drawn.
import { type TestEntry as UiEntry, catalogSpot, fakeApi, fakeApprovals, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { BotFigure } from "../client";
import { NO_SHAPE_MS } from "../client/head";
import type { EntryComponent } from "../client/local";

const RENDERER = "moss.character.renderer", FIGURE = "pack:p#a";
const NAMES = { expressions: ["happy"], motions: [], outfits: [] };

const frame = globalThis.requestAnimationFrame, stop = globalThis.cancelAnimationFrame;
afterEach(() => { cleanup(); globalThis.requestAnimationFrame = frame; globalThis.cancelAnimationFrame = stop; });

/** The bot's own figure, with a renderer that says only what the test has it say; the frames come when the test draws them. */
async function head() {
  let at = performance.now(), next = 0;
  const waits = new Map<number, FrameRequestCallback>();
  globalThis.requestAnimationFrame = ((f: FrameRequestCallback) => { waits.set(++next, f); return next; }) as never;
  globalThis.cancelAnimationFrame = ((id: number) => { waits.delete(id); }) as never;
  const api = fakeApi({
    host: { call: async () => true, on: () => () => undefined }, pluginId: "moss/character",
    points: { "moss.character.packs": [{ pluginId: "p", entryId: "a", value: { id: "a", name: "A", file: "/_t/p/a.vrm", format: "vrm" } }], "moss.character.formats": [{ pluginId: "moss/vrm", entryId: "vrm", value: { id: "vrm", format: "vrm", name: "vrm", capabilities: ["expressions"] } }] },
    settings: { botFigure: FIGURE }, activity: { list: async () => [], watch: () => () => undefined },
  } as never);
  const Draw: EntryComponent = ({ props }) => <div data-draw={JSON.stringify(props)} />;
  const entries = [{ pluginId: "moss/vrm", id: "vrm", spot: RENDERER, key: "vrm", component: "Draw" } as UiEntry];
  const spot = (name: string) => (name === RENDERER ? { name, shape: "keyed" as const, props: {}, declaredBy: "moss/character" } : catalogSpot(name));
  const runtime = runtimeWith({ api: () => api, core: () => fakeCore({}), approvals: fakeApprovals(), spot: spot as never, entries, component: (_p, name) => (name === "Draw" ? Draw : undefined) });
  const said: boolean[] = [];
  render(<TestLayer runtime={runtime}><BotFigure bot="alpha" stands={(now) => said.push(now)} /></TestLayer>);
  await act(() => settle(8));
  const props = () => JSON.parse(document.querySelector("[data-draw]")!.getAttribute("data-draw")!) as Record<string, unknown>;
  const says = (value: Record<string, unknown>) => act(async () => { api.deliver(RENDERER, "moss/vrm", { mount: props().mount, ...value }); await settle(4); });
  const frames = (n: number, ms = 16) => act(async () => { for (let i = 0; i < n; i++) { at += ms; const now = [...waits.values()]; waits.clear(); for (const f of now) f(at); } await settle(2); });
  return { said, props, says, frames };
}
const cells = (c: string) => ({ shape: { columns: 2, rows: 2, cells: c } });

describe("a bot's character takes its face's place", () => {
  test("once something of it is drawn and had two frames to be seen, not once its model is read or its place known", async () => {
    const h = await head();
    expect(h.props().shape).toBe(true);
    await h.says({ names: NAMES, box: { canvas: { width: 64, height: 64 }, figure: { x: 4, y: 4, width: 50, height: 60 } } });
    await h.frames(60);
    // (A picture was drawn, and nothing of it is in it: her textures are still on their way.)
    await h.says(cells("0000"));
    await h.frames(60);
    expect(h.said).toEqual([]);
    await h.says(cells("0100"));
    await h.frames(1);
    expect(h.said).toEqual([]);
    await h.frames(1);
    expect(h.said).toEqual([true]);
    // Its renderer isn't asked any more: reading the picture back stops the page for a moment.
    expect("shape" in h.props()).toBe(false);
  });
  test("and the same whichever its renderer says first", async () => {
    const h = await head();
    await h.says(cells("0100"));
    await h.frames(5);
    expect(h.said).toEqual([]);
    await h.says({ names: NAMES });
    await h.frames(5);
    expect(h.said).toEqual([true]);
  });
  test("gives it back while another model is read, and stands again only once that one is drawn", async () => {
    const h = await head();
    await h.says({ names: NAMES, ...cells("0100") });
    await h.frames(5);
    await h.says({ names: null });
    expect(h.said).toEqual([true, false]);
    expect(h.props().shape).toBe(true);
    await h.says({ names: NAMES });
    await h.frames(60);
    expect(h.said).toEqual([true, false]);
    await h.says(cells("0100"));
    await h.frames(5);
    expect(h.said).toEqual([true, false, true]);
  });
  test("one whose renderer never says where it draws stands all the same, after a while of frames and never while there are none", async () => {
    const h = await head();
    await h.says({ names: NAMES });
    await h.frames(NO_SHAPE_MS / 100 - 10, 100);
    // (A page nobody sees gets no frames: the next one comes an hour later.)
    await h.frames(1, 3_600_000);
    expect(h.said).toEqual([]);
    await h.frames(20, 100);
    await h.frames(2);
    expect(h.said).toEqual([true]);
  });
});
