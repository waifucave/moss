// The `mochi_*` tools end to end on fakes: a tool call on the host half's MCP server reaches `window.mochi` in the panel
// open for the call's session, and what comes back is what a model gets.
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChannelTooLarge } from "../client/channel";
import { fitImage } from "../client/images";
import { imageSize } from "../host/image-size";
import { PanelRelay } from "../host/relay";
import { resultOf } from "../host/tools";
import { fromBase64 } from "../shared/blobs";
import { MAX_IMAGE_SIDE, NO_PANEL } from "../shared/protocol";
import { callTool, channelFor, fakeMochi, fakeScaler, jpegUrl, openPanel, pngUrl, startHost, type FakeMochi, type Hub } from "./fakes";

let hub: Hub;
let a: FakeMochi;
let b: FakeMochi;

beforeEach(() => {
  hub = startHost();
  a = fakeMochi();
  b = fakeMochi();
});

const textOf = (r: { content: { type: string; text?: string }[] }): string => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");

describe("a call reaches the panel for its session", () => {
  test("mochi_run reaches window.mochi in the panel for the call's session and returns its result", async () => {
    await openPanel(hub, "s1", a);
    await openPanel(hub, "s2", b);
    const r = await callTool(hub, "mochi_run", { label: "Rig the eye", commands: [{ name: "param.create", args: { exportId: "ParamEyeLOpen" } }] }, "s2");
    expect(r.isError).toBeUndefined();
    expect(JSON.parse(textOf(r))).toEqual({ revision: 7, itemResults: [{}] });
    // Only the panel of s2 ran it, naming the agent as the author.
    expect(a.calls.filter((c) => c.method === "run")).toEqual([]);
    const call = b.calls.find((c) => c.method === "run")!;
    expect(call.args[0]).toBe("Rig the eye");
    expect(call.args[2]).toEqual({ author: "agent:moss" });
  });

  test("a call with no panel open says to open it", async () => {
    const r = await callTool(hub, "mochi_status", {}, "s1");
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain(NO_PANEL);
    expect(textOf(r)).toContain("Open the Mochi Maker panel in MOSS Code to work on a model.");
  });

  test("a call for a session with no panel open says to open it, though other sessions have one", async () => {
    await openPanel(hub, "s1", a);
    await openPanel(hub, "s2", b);
    const r = await callTool(hub, "mochi_status", {}, "s3");
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain(NO_PANEL);
    expect(a.calls).toEqual([]);
    expect(b.calls).toEqual([]);
  });

  test("a panel that closed is no longer asked", async () => {
    const p = await openPanel(hub, "s1", a);
    await p.channel.request("unregister", { peer: p.peer });
    p.stop();
    const r = await callTool(hub, "mochi_status", {}, "s1");
    expect(textOf(r)).toContain(NO_PANEL);
  });

  test("a panel that never answers is given up on after a short wait", async () => {
    const sent: unknown[] = [];
    const relay = new PanelRelay({ send: (_e, d) => sent.push(d), ackMs: 20 });
    relay.register("p");
    await expect(relay.ask("mochi_status", {})).rejects.toThrow(NO_PANEL);
    expect(sent.length).toBe(1);
  });

  test("a panel that took the call but never replies fails the call, not forever", async () => {
    const relay = new PanelRelay({ send: (_e, d) => setTimeout(() => relay.ack((d as { id: string }).id, "p"), 1), ackMs: 50, replyMs: 40 });
    relay.register("p");
    await expect(relay.ask("mochi_status", {})).rejects.toThrow(/did not answer in time/);
  });

  test("a panel that closes after taking a call fails the call at once, not after the reply time", async () => {
    const relay = new PanelRelay({ send: (_e, d) => setTimeout(() => { relay.ack((d as { id: string }).id, "p"); relay.unregister("p"); }, 1), ackMs: 500, replyMs: 60_000 });
    relay.register("p");
    const started = Date.now();
    await expect(relay.ask("mochi_status", {})).rejects.toThrow("The Mochi Maker panel was closed.");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("two windows on one session: only the panel whose claim comes first runs the request", async () => {
    await openPanel(hub, "s1", a);
    await openPanel(hub, "s1", b);
    const r = await callTool(hub, "mochi_undo", { steps: 2 }, "s1");
    expect(r.isError).toBeUndefined();
    const ran = [a, b].filter((m) => m.calls.some((c) => c.method === "undo")).length;
    expect(ran).toBe(1);
  });

  test("control_held from the editor reaches the tool as an error, with when to retry", async () => {
    a.runError = Object.assign(new Error("The person is editing."), { code: "E_CONTROL_HELD" });
    a.errorJson = (e) => ({ error: { category: "control_held", code: "E_CONTROL_HELD", message: (e as Error).message, details: { holder: "person", retryAfter: 1200 } } });
    await openPanel(hub, "s1", a);
    const r = await callTool(hub, "mochi_run", { label: "x", commands: [{ name: "param.create" }] }, "s1");
    expect(r.isError).toBe(true);
    const body = JSON.parse(textOf(r)) as { error: { category: string; code: string; message: string; details: { retryAfter: number } } };
    expect(body.error.category).toBe("control_held");
    expect(body.error.code).toBe("E_CONTROL_HELD");
    expect(body.error.details.retryAfter).toBe(1200);
  });

  test("the read tools pass through, and an unknown tool is refused", async () => {
    await openPanel(hub, "s1", a);
    const s = JSON.parse(textOf(await callTool(hub, "mochi_status", {}, "s1"))) as { revision: number; transactions: number };
    expect([s.revision, s.transactions]).toEqual([7, 2]);
    expect(JSON.parse(textOf(await callTool(hub, "mochi_describe", { errorCodes: true }, "s1")))).toEqual(["E_NOT_FOUND"]);
    await expect(callTool(hub, "mochi_nothing", {}, "s1")).rejects.toThrow(/unknown tool/);
  });

  test("undo and redo take their steps", async () => {
    await openPanel(hub, "s1", a);
    await callTool(hub, "mochi_undo", { steps: 3 }, "s1");
    await callTool(hub, "mochi_redo", {}, "s1");
    expect(a.calls.filter((c) => c.method === "undo" || c.method === "redo").map((c) => [c.method, c.args[0]])).toEqual([["undo", 3], ["redo", 1]]);
  });

  test("a long answer comes whole; past what can be handed over, whole objects with the count and how to ask for the rest", () => {
    const items = (n: number) => ({ total: n, items: Array.from({ length: n }, (_, i) => ({ uid: `mesh_${i}`, name: "x".repeat(60) })) });
    const said = (n: number) => { const c = resultOf({ ok: true, value: items(n) }).content[0]!; return c.type === "text" ? c.text : ""; };
    expect(JSON.parse(said(3_000))).toEqual(items(3_000));
    const [line, ...rest] = said(20_000).split("\n"), v = JSON.parse(rest.join("\n")) as ReturnType<typeof items>;
    expect(v.total).toBe(20_000);
    expect(line).toBe(`Too long to hand over whole. Here is items: the first ${v.items.length.toLocaleString("en-US")} of 20,000 items. Ask for less with mochi_query's where, fields, offset and limit.`);
  });

  test("mochi_status names the model, the folder it is saved in and whether it has unsaved changes", async () => {
    await openPanel(hub, "s1", a, { deps: { about: () => ({ name: "Hana", folder: null, unsaved: true }) } });
    expect(JSON.parse(textOf(await callTool(hub, "mochi_status", {}, "s1")))).toEqual({ name: "Hana", folder: null, unsaved: true, revision: 7, transactions: 2, pose: { ParamAngleX: 0 }, selection: { uid: null, vertices: [] } });
  });
});

describe("pictures", () => {
  test("a render comes back as an image under 1024 px", async () => {
    await openPanel(hub, "s1", a);
    const r = await callTool(hub, "mochi_render", { pose: { ParamAngleX: 30 } }, "s1");
    expect(r.isError).toBeUndefined();
    const image = r.content.find((c) => c.type === "image")!;
    expect(image.mimeType).toBe("image/png");
    const size = imageSize(fromBase64(image.data!))!;
    expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(MAX_IMAGE_SIDE);
    expect(size).toEqual({ width: 1024, height: 768 });
    // The pose was set first, and the view settled before the picture was taken.
    expect(a.calls.find((c) => c.method === "setPose")?.args[0]).toEqual({ ParamAngleX: 30 });
  });

  test("a look leaves the person's pose as it was: render, evaluate and sweep put back what they set, and not what the person moved meanwhile", async () => {
    await openPanel(hub, "s1", a);
    a.poseNow = { ParamAngleX: 5, ParamMouth: 1 };
    const render = JSON.parse(textOf(await callTool(hub, "mochi_render", { pose: { ParamAngleX: 30 } }, "s1"))) as { pose: unknown };
    expect(render.pose).toEqual({ ParamAngleX: 30, ParamMouth: 1 });
    expect(a.poseNow).toEqual({ ParamAngleX: 5, ParamMouth: 1 });
    await callTool(hub, "mochi_evaluate", { pose: { ParamAngleX: 30, ParamMouth: 0 } }, "s1");
    expect(a.poseNow).toEqual({ ParamAngleX: 5, ParamMouth: 1 });
    a.screenshot = async () => { a.poseNow.ParamAngleX = 12; return a.shot; };
    await callTool(hub, "mochi_render", { pose: { ParamAngleX: 30, ParamMouth: 0 } }, "s1");
    expect(a.poseNow).toEqual({ ParamAngleX: 12, ParamMouth: 1 });
    a.screenshot = async () => { throw new Error("no picture"); };
    expect((await callTool(hub, "mochi_sweep", { parameter: "ParamMouth", values: [0.2, 0.4] }, "s1")).isError).toBe(true);
    expect(a.poseNow).toEqual({ ParamAngleX: 12, ParamMouth: 1 });
  });

  test("a view with no room to draw in is said so, never handed over as a picture", async () => {
    await openPanel(hub, "s1", a, { scaler: fakeScaler({ width: 1, height: 700 }) });
    for (const [tool, args] of [["mochi_render", { pose: { ParamAngleX: 9 } }], ["mochi_sweep", { parameter: "ParamAngleX", values: [1, 2] }]] as const) {
      const r = await callTool(hub, tool, args, "s1");
      expect([tool, r.isError, r.content.some((c) => c.type === "image")]).toEqual([tool, true, false]);
      expect(textOf(r)).toContain("The editor's view is 1 x 700 pixels, too small to show the model: ask the person to make the Mochi Maker panel wider.");
    }
    expect(a.poseNow).toEqual({ ParamAngleX: 0 });
  });

  test("a render asked for smaller is smaller, and never larger than 1024", async () => {
    await openPanel(hub, "s1", a);
    const small = (await callTool(hub, "mochi_render", { maxSide: 256 }, "s1")).content.find((c) => c.type === "image")!;
    expect(imageSize(fromBase64(small.data!))).toEqual({ width: 256, height: 192 });
    const big = (await callTool(hub, "mochi_render", { maxSide: 4000 }, "s1")).content.find((c) => c.type === "image")!;
    expect(imageSize(fromBase64(big.data!))).toEqual({ width: 1024, height: 768 });
  });

  test("a large render goes through the channel, whole when the channel carries it", async () => {
    const scaler = fakeScaler();
    scaler.pngPadding = 300_000;
    const p = await openPanel(hub, "s1", a, { scaler });
    const r = await callTool(hub, "mochi_render", {}, "s1");
    const image = r.content.find((c) => c.type === "image")!;
    expect(image.mimeType).toBe("image/png");
    expect(image.data!.length).toBeGreaterThan(300_000);
    const reply = p.requests.find((q) => q.method === "reply")!;
    expect(reply.size).toBeGreaterThan(64 * 1024);
    expect(scaler.encodes.every((e) => e.type === "image/png")).toBe(true);
  });

  test("on the link that carries 64 KiB the same render is sent as a smaller JPEG that fits", async () => {
    const scaler = fakeScaler();
    scaler.pngPadding = 300_000;
    const p = await openPanel(hub, "s1", a, { scaler, limit: 60 * 1024 });
    const r = await callTool(hub, "mochi_render", {}, "s1");
    const image = r.content.find((c) => c.type === "image")!;
    expect(image.mimeType).toBe("image/jpeg");
    expect(p.requests.find((q) => q.method === "reply")!.size).toBeLessThan(60 * 1024);
    expect(scaler.encodes.some((e) => e.type === "image/jpeg")).toBe(true);
    // The message that does not fit is refused by the link, not cut.
    await expect(p.channel.request("reply", { id: "x", reply: "y".repeat(70 * 1024) })).rejects.toBeInstanceOf(ChannelTooLarge);
  });

  test("a picture that is over 1024 px is never handed on by the host half", () => {
    const over = resultOf({ ok: true, value: {}, images: [{ data: pngUrl(2000, 900).split(",")[1]!, mimeType: "image/png", width: 2000, height: 900 }] });
    expect(over.isError).toBe(true);
    const fine = resultOf({ ok: true, value: {}, images: [{ data: jpegUrl(800, 600).split(",")[1]!, mimeType: "image/jpeg", width: 800, height: 600 }] });
    expect(fine.isError).toBeUndefined();
    const unreadable = resultOf({ ok: true, value: {}, images: [{ data: "AAAA", mimeType: "image/png", width: 1, height: 1 }] });
    expect(unreadable.isError).toBe(true);
  });

  test("a sweep is one contact sheet, the pose is put back, and 17 values are refused", async () => {
    await openPanel(hub, "s1", a);
    const r = await callTool(hub, "mochi_sweep", { parameter: "ParamAngleX", values: [-30, 0, 30, 60] }, "s1");
    const image = r.content.find((c) => c.type === "image")!;
    expect(Math.max(...Object.values(imageSize(fromBase64(image.data!))!))).toBeLessThanOrEqual(MAX_IMAGE_SIDE);
    const sets = a.calls.filter((c) => c.method === "setPose").map((c) => (c.args[0] as Record<string, number>).ParamAngleX);
    expect(sets).toEqual([-30, 0, 30, 60, 0]);
    const tooMany = await callTool(hub, "mochi_sweep", { parameter: "ParamAngleX", values: Array.from({ length: 17 }, (_, i) => i) }, "s1");
    expect(tooMany.isError).toBe(true);
  });

  test("fitImage keeps a picture that already fits, as it is", async () => {
    const scaler = fakeScaler({ width: 800, height: 600 });
    const url = pngUrl(800, 600);
    const part = await fitImage(url, { maxBytes: 1_000_000 }, scaler);
    expect([part.width, part.height, part.mimeType]).toEqual([800, 600, "image/png"]);
    expect(scaler.encodes).toEqual([]);
  });

  test("a picture that fits no way is refused with why", async () => {
    const scaler = fakeScaler();
    scaler.pngPadding = 10_000_000;
    await expect(fitImage(pngUrl(2048, 1536), { maxBytes: 10 }, scaler)).rejects.toThrow(/too large for the link/);
  });
});

describe("exports into the project's folder", () => {
  test("an export names a folder inside the project, and one outside it is refused", async () => {
    const seen: [string | undefined, string][] = [];
    await openPanel(hub, "s1", a, { deps: { exportViaEditor: async (only, into) => { seen.push([only, into]); return { dir: `Hana/${into}`, files: ["motions/idle.motion3.json"] }; } } });
    const ok = JSON.parse(textOf(await callTool(hub, "mochi_export", { motionsOnly: true, into: "out/model" }, "s1"))) as { dir: string; files: string[]; report: unknown };
    expect([ok.dir, ok.files]).toEqual(["Hana/out/model", ["motions/idle.motion3.json"]]);
    expect(seen).toEqual([["motions", "out/model"]]);
    for (const into of ["../up", "/abs", "a/../../b"]) expect((await callTool(hub, "mochi_export", { into }, "s1")).isError).toBe(true);
  });

  test("a movie's files are written inside the project's folder and listed by name and size, never sent back", async () => {
    const written: [string, string[]][] = [];
    await openPanel(hub, "s1", a, { deps: { writeInProject: async (into, files) => { written.push([into, files.map(([n]) => n)]); return { dir: `Hana/${into}` }; } } });
    const r = await callTool(hub, "mochi_export_movie", { motion: "idle", format: "png" }, "s1");
    expect(written).toEqual([["export", ["frame-0001.png", "frame-0002.png"]]]);
    const body = JSON.parse(textOf(r)) as { dir: string; frames: number; files: { name: string; size: number }[] };
    expect(body.dir).toBe("Hana/export");
    expect(body.files).toEqual([{ name: "frame-0001.png", size: 3 }, { name: "frame-0002.png", size: 3 }]);
    expect(a.calls.find((c) => c.method === "exportMovie")?.args[0]).toEqual({ motion: "idle", format: "png" });
  });

  test("a model with no folder of its own: both exports are refused before the editor works anything out", async () => {
    await openPanel(hub, "s1", a, { deps: { about: () => ({ name: "New", folder: null }) } });
    let exported = 0;
    a.export = async () => { exported++; return { report: {} }; };
    for (const [tool, args] of [["mochi_export", {}], ["mochi_export_movie", { motion: "idle" }]] as const) expect([tool, textOf(await callTool(hub, tool, args, "s1"))]).toEqual([tool, expect.stringContaining("Save the project to a folder first")]);
    expect([exported, a.calls.filter((c) => c.method === "exportMovie").length]).toEqual([0, 0]);
  });

  test("a movie's range is the whole motion or its work area; seconds are refused, never dropped for the whole motion", async () => {
    await openPanel(hub, "s1", a);
    const seconds = await callTool(hub, "mochi_export_movie", { motion: "idle", range: [1, 3] }, "s1");
    expect([seconds.isError, textOf(seconds)]).toEqual([true, expect.stringContaining("range is scene (the whole motion) or workArea; it can't be given in seconds. Nothing was exported.")]);
    expect(a.calls.filter((c) => c.method === "exportMovie")).toEqual([]);
    await callTool(hub, "mochi_export_movie", { motion: "idle", range: "workArea" }, "s1");
    expect(a.calls.find((c) => c.method === "exportMovie")?.args[0]).toEqual({ motion: "idle", range: "workArea" });
  });
});

describe("the editor's entry", () => {
  test("the host half reads the editor's page as text from the plugin's own folder and answers where its files are served and which to load; no download", async () => {
    const folder = mkdtempSync(join(tmpdir(), "mochi-editor-"));
    writeFileSync(join(folder, "index.html"), '<script type="module" crossorigin src="./assets/index-1.js"></script><link rel="stylesheet" crossorigin href="./assets/index-1.css">');
    const hub = startHost({ editorFolder: folder });
    const { channel } = channelFor(hub);
    expect(await channel.request("editorEntry")).toEqual({ base: "/_p/mochi-maker/editors/editor-web/", scripts: ["assets/index-1.js"], styles: ["assets/index-1.css"], preloads: [] });
    rmSync(folder, { recursive: true, force: true });
  });

  test("a copy of MOSS with no build of the editor says so plainly", async () => {
    const hub = startHost({ editorFolder: join(tmpdir(), "mochi-no-such-editor-folder") });
    const { channel } = channelFor(hub);
    await expect(channel.request("editorEntry")).rejects.toThrow("has no build of Mochi Maker's editor");
  });
});
