// A computer in use, on two whole engines paired as a person pairs them (joined-engines.ts): an agent that works on Studio, its card on Desk, and the screen taken over
// from Desk and given back. The link is in memory and the screen's helper a stand-in; what OpenSky does is said to the engine as OpenSky says it.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ScreenDisplay, ScreenWork } from "@waifucave/moss-protocol";
import { botManifest, pluginFromFolder, writePlugin } from "../../src/bots/tests/fixtures";
import { SystemClock } from "../../src/clock/system-clock";
import { FakeSessionDriver } from "../../src/contracts/fakes/session-host";
import { privacyOf } from "../../src/screen/bot-screen";
import { FakeAgentBackend, type AgentStep } from "../../src/contracts/fakes/agent-backend";
import { mainSessionIdFor } from "../../src/sessions/ids";
import { FakeHelper } from "./fakes";
import { countingDecoders, joinEngines, openView, waitFor, type AppConn, type JoinedEngine } from "./joined-engines";

setDefaultTimeout(120_000);
const stops: (() => Promise<void>)[] = [];
afterEach(async () => { for (const s of stops.splice(0).reverse()) await s(); });

type Said = { session?: string; bot?: string; computer: string; now: ScreenWork | null };
/** What an engine's app hears of computers in use. */
async function hears(e: { app: AppConn }): Promise<Said[]> {
  const out: Said[] = [];
  await e.app.call("events.subscribe", { areas: ["screen"] });
  e.app.hears.add((m) => { const p = m["params"] as { event?: { type?: string } & Said } & { type?: string } & Said | undefined, ev = p?.event ?? p; if (ev?.type === "screen_work_changed") out.push(ev); });
  return out;
}
/** What an engine says no with. */
const refused = (call: Promise<unknown>): Promise<string> => call.then(() => "it was done", (err: unknown) => String(err));
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** Desk runs Luna, whose agent works on Studio in `session`. */
async function two(script: AgentStep[][]) {
  const root = realpathSync(mkdtempSync(join(process.platform === "linux" ? "/var/tmp" : tmpdir(), "moss-two-screens-")));
  stops.push(async () => rmSync(root, { recursive: true, force: true }));
  const luna = writePlugin(join(root, "plugins"), "luna", { "moss.json": botManifest("luna", "Luna"), "bot/instructions.md": "You are Luna." });
  const made = new Map<string, FakeAgentBackend>(), helper = new FakeHelper();
  /** The agent's program ending in the middle of its turn. */
  const died = Promise.withResolvers<never>();
  died.promise.catch(() => undefined);
  const e = await joinEngines({
    root, plugins: (await pluginFromFolder(luna)).inputs, helper: { spawn: helper.spawn },
    backends: (name) => { 
      const b = new FakeAgentBackend({ id: "fake", clock: new SystemClock(), script }), start = b.start.bind(b);
      b.start = async (spec) => { const s = await start(spec), prompt = s.prompt.bind(s); s.prompt = (input) => Promise.race([prompt(input), died.promise]); return s; };
      made.set(name, b);
      return [b];
    },
  });
  stops.push(() => e.stop());
  const side = (x: JoinedEngine) => x.daemon.mossParts.bots()!;
  await e.desk.app.call("main.set", { device: e.desk.daemon.mossParts.links()!.key.id });
  await waitFor("Desk running Luna", () => side(e.desk).bots.botsRunHere().includes("luna"));
  await waitFor("Studio knowing it", () => side(e.studio).bots.computerFor("luna") === "Desk");
  mkdirSync(join(root, "Studio-user", "project"), { recursive: true });
  const r = await e.desk.daemon.mossParts.agents()!.manager.start({ caller: { kind: "bot", bot: "luna", session: mainSessionIdFor("luna"), origin: "bot" }, backend: "fake", prompt: "Look.", root: "home/Studio/project", title: "Look", computer: "Studio" });
  await r.up;
  await waitFor("its agent on Studio", () => made.get("Studio")!.sessions[0]);
  const screens = e.studio.daemon.mossParts.botScreens(), session = r.sessionId;
  /** As OpenSky says it: the call, the app the person let it use, and the picture the call gave back. */
  const works = () => { screens.began(session, "Check the page"); screens.acted("luna", session, { on: "app", app: "Notes" }, { coding: true }); screens.answered(session, [{ type: "image", mimeType: "image/png", data: PNG }]); };
  return { e, crash: () => died.reject(new Error("the agent's program ended")), screens, session, works, desk: await hears(e.desk), studio: await hears(e.studio) };
}

test("a session works on Studio: Desk's window hears it, reads its picture from there, takes the screen over and gives it back; it waits meanwhile", async () => {
  const { e, screens, session, works, desk, studio } = await two([[{ say: "Working." }, { wait: true }, { say: "Done." }]]);
  expect(await e.desk.app.call<{ list: ScreenWork[] }>("screen.works", {})).toEqual({ list: [] });
  works();
  const now = await waitFor("its picture told on Desk", () => desk.at(-1)?.now?.picture === undefined ? undefined : desk.at(-1)!.now!);
  expect(now).toEqual({ session, computer: "Studio", on: "app", app: "Notes", doing: "Check the page", picture: expect.any(Number) });
  expect((await e.desk.app.call<{ list: ScreenWork[] }>("screen.works", {})).list).toEqual([now]);
  expect((await e.studio.app.call<{ list: ScreenWork[] }>("screen.works", {})).list).toEqual([{ ...now, here: true }]);
  const seen = await e.desk.app.call<{ image?: { number: number; width: number; data: string } }>("screen.work", { session, computer: "Studio" });
  expect([seen.image!.number, seen.image!.width, Buffer.from(seen.image!.data, "base64").subarray(0, 2).toString("hex")]).toEqual([now.picture!, 1, "ffd8"]);

  // Desk watches the screen, and takes it through that watch.
  const { displays } = await e.desk.app.call<{ displays: ScreenDisplay[] }>("screen.remote.displays", { computer: "Studio" });
  const view = await e.desk.app.call<{ session: string; stream: string }>("screen.remote.watch", { computer: "Studio", display: displays[0]!.id });
  expect(await refused(e.desk.app.call("screen.take", { session, computer: "Studio", stream: "sc_none" }))).toContain("watching it on");
  await e.desk.app.call("screen.take", { session, computer: "Studio", stream: view.stream });
  await waitFor("both hearing who has it", () => desk.at(-1)?.now?.taken !== undefined && studio.at(-1)?.now?.taken !== undefined);
  // (Both are Macs here, so each goes by its name.)
  expect([desk.at(-1)!.now!.taken, studio.at(-1)!.now!.taken]).toEqual([{ mine: true, by: "Desk" }, { by: "Desk" }]);
  expect(screens.held(undefined, session)).toBe(true);
  // On Studio itself there is nothing to give back: it is Desk's.
  expect(await refused(e.studio.app.call("screen.giveBack", { session }))).toContain("from a device");
  await e.desk.app.call("screen.giveBack", { session, computer: "Studio" });
  await waitFor("given back", () => desk.at(-1)?.now?.taken === undefined && studio.at(-1)?.now?.taken === undefined);
  expect(screens.held(undefined, session)).toBe(false);
  const told = () => e.studio.daemon.mossParts.bots()!.host.history(session).flatMap((x) => (x.type === "input" && x.input.from !== "user" && "label" in x.input && x.input.label === "Screen" ? [x.input.from] : []));
  await waitFor("both words in its conversation", () => told().length === 2, 15_000);
  expect(told()).toEqual(["note", "notice"]);

  // Taken again, then Desk's view ends: Studio has it back by itself.
  await e.desk.app.call("screen.take", { session, computer: "Studio", stream: view.stream });
  await e.desk.app.call("screen.remote.stop", { session: view.session });
  await waitFor("the session having it back", () => !screens.held(undefined, session), 15_000);
});

test("the agent's program ends in the middle: the use is over on both, and no picture is left", async () => {
  const { e, crash, session, works, desk } = await two([[{ say: "Working." }, { wait: true }]]);
  works();
  await waitFor("its picture told on Desk", () => desk.at(-1)?.now?.picture !== undefined);
  crash();
  await waitFor("over on Desk", () => desk.at(-1)?.now === null);
  expect(await e.desk.app.call<unknown>("screen.work", { session, computer: "Studio" })).toEqual({ now: null });
  expect([await e.desk.app.call<unknown>("screen.works", {}), await e.studio.app.call<unknown>("screen.works", {})]).toEqual([{ list: [] }, { list: [] }]);
});

test("a private chat on Studio uses the computer: MOSS Code's window there hears it and reads its picture; MOSS's window there and Desk hear and read nothing, also of its end", async () => {
  const { e, screens, desk, studio } = await two([[{ say: "Working." }, { wait: true }]]);
  const host = e.studio.daemon.mossParts.bots()!.host, chat = "c_private", moss = await e.studio.join("moss"), other = await hears({ app: moss });
  stops.push(async () => moss.close());
  host.open({ id: chat, kind: "coding", computer: "Studio", root: `home/Studio/${chat}`, backend: "moss-code", chat: {}, private: true }, new FakeSessionDriver());
  await host.sendUser(chat, { text: "Look.", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: Date.now() });
  screens.acted(undefined, chat, { on: "app", app: "Notes" }, { private: privacyOf(host.get(chat), undefined) });
  screens.answered(chat, [{ type: "image", mimeType: "image/png", data: PNG }]);
  await waitFor("its picture told in its window", () => studio.at(-1)?.now?.picture !== undefined);
  expect((await e.studio.app.call<{ list: ScreenWork[] }>("screen.works", {})).list).toEqual([{ session: chat, computer: "Studio", here: true, on: "app", app: "Notes", picture: expect.any(Number) }]);
  expect((await e.studio.app.call<{ image?: unknown }>("screen.work", { session: chat })).image).toBeDefined();
  for (const [app, at] of [[moss, {}], [e.desk.app, { computer: "Studio" }]] as const) {
    expect(await app.call<unknown>("screen.works", {})).toEqual({ list: [] });
    expect(await app.call<unknown>("screen.work", { session: chat, ...at })).toEqual({ now: null });
  }
  screens.ended(chat);
  await waitFor("its end told in its window", () => studio.at(-1)?.now === null);
  expect([other, desk]).toEqual([[], []]);
});

test("Studio stops: what was used there is away on Desk at once", async () => {
  const { e, works, desk } = await two([[{ say: "Working." }, { wait: true }]]);
  works();
  await waitFor("told on Desk", () => desk.at(-1)?.now?.picture !== undefined);
  e.studio.app.close();
  await e.studio.daemon.stop();
  await waitFor("away on Desk", () => desk.at(-1)?.now === null);
});
