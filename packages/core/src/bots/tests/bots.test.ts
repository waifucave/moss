// The bot service (../service.ts) end to end: a plugin declares a bot, the core loads it from the registry, lists it
// with its state, and runs its one conversation and its side threads, on a temp home that survives restarts.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BotView, MOSS_ERR, RoutineRunView, SESSIONS_EVENTS, SessionView } from "@waifucave/moss-protocol";
import { ContractError, isContractError } from "../../contracts/common";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeFence } from "../../contracts/fakes/fence";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { DeliveredInput } from "../../contracts/session-host";
import type { FakePluginInput } from "../../contracts/fakes/plugin-registry";
import { sessionLogPath } from "../../sessions/ids";
import { projectRecords } from "../../sessions/wire";
import { botPaths, userLayerFile } from "../paths";
import { routineResultId, type BotServiceEvent } from "../service";
import { ALPHA_FOLDER, boot, botManifest, pluginFromFolder, removeTemps, tempDir, writePlugin } from "./fixtures";

afterEach(removeTemps);

const user = (text: string, id = `m-${text}`) => ({ text, device: "studio0000000000000", sentAt: 1, clientMessageId: id });

async function alphaInputs(): Promise<FakePluginInput[]> {
  return (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs;
}

/** A pack of two bots in child plugins (`pack/luna`, `pack/nova`), each in its own folder. */
function packFolder(root: string): string {
  const child = (name: string) => ({
    [`plugins/${name}/moss.json`]: botManifest(undefined, name[0]!.toUpperCase() + name.slice(1)),
    [`plugins/${name}/bot/instructions.md`]: `You are ${name}.`,
  });
  return writePlugin(root, "pack", { "moss.json": { manifest: 1, id: "pack", name: "A pack of bots" }, ...child("luna"), ...child("nova") });
}

describe("Alpha", () => {
  test("the plugin-era Alpha fixture is a valid plugin with one bot and nothing else", async () => {
    // Alpha as the bundled plugin bot she was (a fixture since lane MC: she is the default bot now, default-bot.ts).
    const { report } = await pluginFromFolder(ALPHA_FOLDER, { bundled: true });
    expect(report.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(report.top.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.top.bot).toBe(true);
    expect(report.top.class).toBe("data");
    expect(report.children).toEqual([]);
  });

  test("Alpha's manifest names lane G's look as soon as it is in the folder", () => {
    // Lane G ships Alpha's tab look and assets (plan §4 G): `tab/theme.json`, `tab/layout.json`, `assets/alpha.vrm`
    // and the portrait. Alpha's manifest is D's and must name each one that exists, as spec §5.9's example does.
    const manifest = JSON.parse(readFileSync(join(ALPHA_FOLDER, "moss.json"), "utf8")) as {
      icon?: string; contributes: { bot: Record<string, unknown>; themes?: { id: string; file: string }[] };
    };
    const has = (p: string) => existsSync(join(ALPHA_FOLDER, ...p.split("/")));
    const bot = manifest.contributes.bot as { theme?: string; layout?: string; avatar?: unknown };
    if (has("tab/theme.json")) {
      expect(manifest.contributes.themes).toContainEqual({ id: "alpha", file: "tab/theme.json" });
      expect(bot.theme).toBe("alpha");
    } else expect(bot.theme).toBeUndefined();
    if (has("tab/layout.json")) expect(bot.layout).toBe("tab/layout.json");
    else expect(bot.layout).toBeUndefined();
    // Her figure is an avatar pack now (the avatar plugin's `moss.character.packs`): her bot names none.
    expect(bot.avatar).toBeUndefined();
  });

  test("the core loads Alpha and lists it with its state; its one conversation opens with its greeting", async () => {
    const home = tempDir();
    const b = await boot({ home, plugins: await alphaInputs() });
    const views = b.bots.list();
    expect(views).toHaveLength(1);
    const alpha = BotView.parse(views[0]);
    expect(alpha).toEqual({
      id: "alpha", name: "Alpha", model: "anthropic/claude-sonnet-5-5", effort: "medium",
      userLayer: [], state: "idle", computer: "Studio", mainSession: "b_alpha",
    });
    expect(b.host.get("b_alpha")).toMatchObject({ kind: "bot", bot: "alpha", title: "Alpha", model: "anthropic/claude-sonnet-5-5", effort: "medium" });
    const events = projectRecords(b.host.history("b_alpha"), { kind: "bot" });
    expect(events).toMatchObject([{ type: "assistant_message", text: readFileSync(join(ALPHA_FOLDER, "bot/greeting.md"), "utf8").trim() }]);
    expect(readFileSync(join(botPaths(home, "alpha").memory, "MEMORY.md"), "utf8")).toBe(readFileSync(join(ALPHA_FOLDER, "bot/memory/MEMORY.md"), "utf8"));
    expect(b.drivers.made.map((m) => [m.ctx.sessionId, m.ctx.kind, m.ctx.current().instructions.startsWith("You are Alpha")])).toEqual([["b_alpha", "bot", true]]);
    expect(b.warnings).toEqual([]);
    await b.shutdown();
  });

  test("starting a bot sweeps its leftover temp files", async () => {
    const home = tempDir();
    mkdirSync(botPaths(home, "alpha").memory, { recursive: true });
    writeFileSync(join(botPaths(home, "alpha").memory, "leave.tmp-0123456789abcdef"), "half-written");
    const b = await boot({ home, plugins: await alphaInputs() });
    expect(existsSync(join(botPaths(home, "alpha").memory, "leave.tmp-0123456789abcdef"))).toBe(false);
    expect(b.warnings).toEqual([]);
    await b.shutdown();
  });

  test("Alpha keeps one conversation across restarts: the same session, the whole history, no second greeting", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const first = await boot({ home, clock, plugins: await alphaInputs() });
    await first.host.sendUser("b_alpha", user("hi, I'm Sam"));
    await flush();
    const d = first.drivers.for("b_alpha");
    d.emit({ type: "assistant_message", text: "Nice to meet you, Sam." });
    d.end({ text: "Nice to meet you, Sam.", usage: { inputTokens: 900, outputTokens: 12 } });
    await flush();
    await first.shutdown();
    rmSync(join(botPaths(home, "alpha").memory, "MEMORY.md"));

    const second = await boot({ home, clock, plugins: await alphaInputs() });
    expect(second.bots.get("alpha")?.mainSession).toBe("b_alpha");
    const texts = projectRecords(second.host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "user_message" || e.type === "assistant_message").map((e) => e.text);
    expect(texts).toEqual([readFileSync(join(ALPHA_FOLDER, "bot/greeting.md"), "utf8").trim(), "hi, I'm Sam", "Nice to meet you, Sam."]);
    // Starter memories are copied once: the bot's own deletion stands.
    expect(existsSync(join(botPaths(home, "alpha").memory, "MEMORY.md"))).toBe(false);
    await second.host.sendUser("b_alpha", user("what's my name?"));
    await flush();
    expect(second.drivers.for("b_alpha").turns.map((t) => t.input)).toMatchObject([{ from: "user", text: "what's my name?" }]);
    const seqs = second.host.history("b_alpha").map((r) => r.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i));
    expect(existsSync(sessionLogPath(home, "alpha", "b_alpha"))).toBe(true);
    await second.shutdown();
  });

  test("a turn that fails doesn't end Alpha's conversation, now or after a restart", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const first = await boot({ home, clock, plugins: await alphaInputs() });
    await first.host.sendUser("b_alpha", user("hi"));
    await flush();
    first.drivers.for("b_alpha").end({ reason: "failed", failure: "sign-in", text: "sign in to Anthropic again" });
    await flush();
    expect(first.bots.get("alpha")?.state).toBe("idle");
    const turnEnds = projectRecords(first.host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "turn_completed");
    expect(turnEnds).toMatchObject([{ stopReason: "error" }]);
    await first.shutdown();

    const second = await boot({ home, clock, plugins: await alphaInputs() });
    expect(second.bots.list().map((v) => v.id)).toEqual(["alpha"]);
    expect(second.warnings).toEqual([]);
    expect(await second.host.sendUser("b_alpha", user("signed in now"))).toMatchObject({ disposition: "turn" });
    await second.shutdown();
  });
});

describe("bots from plugins", () => {
  test("one bot per plugin: a pack keeps each bot in a child plugin, with pack ids and their own files", async () => {
    const root = tempDir();
    const home = tempDir();
    const pack = await pluginFromFolder(packFolder(root));
    expect(pack.report.ok).toBe(true);
    const b = await boot({ home, plugins: pack.inputs });
    expect(b.bots.list().map((v) => [v.id, v.mainSession])).toEqual([["pack/luna", "b_pack--luna"], ["pack/nova", "b_pack--nova"]]);
    for (const v of b.bots.list()) BotView.parse(v);
    await b.host.sendUser("b_pack--luna", user("hello Luna"));
    await flush();
    expect(existsSync(sessionLogPath(home, "pack/luna", "b_pack--luna"))).toBe(true);
    expect(sessionLogPath(home, "pack/luna", "b_pack--luna")).toContain(join("transcripts", "pack--luna"));
    expect(b.bots.paths("pack/luna").memory).toBe(join(home, "bots", "pack--luna", "memory"));
    await b.shutdown();
  });

  test("a manifest can't hold two bots: `bot` is one entry", async () => {
    const root = tempDir();
    const dir = writePlugin(root, "twins", {
      "moss.json": { manifest: 1, id: "twins", name: "Twins", contributes: { bot: [{ name: "A", instructions: "a.md" }, { name: "B", instructions: "b.md" }] } },
      "a.md": "You are A.",
      "b.md": "You are B.",
    });
    const { report, inputs } = await pluginFromFolder(dir);
    expect(report.top.issues.some((i) => i.severity === "error" && i.path === "/contributes/bot")).toBe(true);
    const b = await boot({ home: tempDir(), plugins: inputs });
    expect(b.bots.list()).toEqual([]);
    await b.shutdown();
  });

  test("a bot goes when its plugin goes off, and comes back to the same conversation; its memory and transcript stay", async () => {
    const root = tempDir();
    const home = tempDir();
    const b = await boot({ home, plugins: (await pluginFromFolder(packFolder(root))).inputs });
    const events: BotServiceEvent[] = [];
    b.bots.onEvent((e) => events.push(e));
    await b.host.sendUser("b_pack--luna", user("remember the plants"));
    await flush();
    await b.registry.setEnabled("pack/luna", false);
    await b.bots.settled();
    expect(b.bots.list().map((v) => v.id)).toEqual(["pack/nova"]);
    // Switched off, not let go of: it keeps what it is owed (`letGo` reads the registry, so a restart agrees).
    expect(events.filter((e) => e.type === "bot_removed")).toEqual([{ type: "bot_removed", ts: b.clock.now(), id: "pack/luna", reason: "off" }]);
    expect(b.bots.letGo("pack/luna")).toBe(false);
    expect(b.host.isAttached("b_pack--luna")).toBe(false);
    expect(b.drivers.for("b_pack--luna").stopped).toBe(true);
    SESSIONS_EVENTS.botRemoved.schema.parse(events.find((e) => e.type === "bot_removed"));

    await b.registry.setEnabled("pack", false);
    await b.bots.settled();
    expect(b.bots.list()).toEqual([]);

    await b.registry.setEnabled("pack", true);
    await b.registry.setEnabled("pack/luna", true);
    await b.bots.settled();
    expect(b.bots.list().map((v) => v.id).sort()).toEqual(["pack/luna", "pack/nova"]);
    const inputs = b.host.history("b_pack--luna").filter((r) => r.type === "input").map((r) => (r.type === "input" && r.input.from === "user" ? r.input.text : ""));
    expect(inputs).toEqual(["remember the plants"]);
    expect(b.host.history("b_pack--luna").filter((r) => r.type === "turn_ended")).toMatchObject([{ end: { reason: "interrupted" } }]);
    await b.shutdown();
  });

  test("a bot whose instructions can't be read isn't loaded, and says why", async () => {
    const root = tempDir();
    const dir = writePlugin(root, "ghost", { "moss.json": botManifest("ghost", "Ghost"), "bot/instructions.md": "You are Ghost." });
    const { inputs } = await pluginFromFolder(dir);
    rmSync(join(dir, "bot", "instructions.md"));
    const b = await boot({ home: tempDir(), plugins: inputs });
    expect(b.bots.list()).toEqual([]);
    expect(b.warnings.join("\n")).toContain("the bot ghost isn't loaded: its instructions");
    await b.shutdown();
  });

  test("a plugin's change applies live: new instructions reach the driver, and the view follows", async () => {
    const root = tempDir();
    const dir = writePlugin(root, "luna", { "moss.json": botManifest("luna", "Luna"), "bot/instructions.md": "You are Luna." });
    const first = await pluginFromFolder(dir);
    const b = await boot({ home: tempDir(), plugins: first.inputs });
    const ctx = b.drivers.made[0]!.ctx;
    expect(ctx.current().instructions).toBe("You are Luna.");
    writeFileSync(join(dir, "bot", "instructions.md"), "You are Luna, and you love the night sky.");
    writeFileSync(join(dir, "moss.json"), JSON.stringify(botManifest("luna", "Luna Moon")));
    const changed = await pluginFromFolder(dir);
    // A data edit applies at once (§5.6); a change to what runs would wait for the user's OK.
    b.registry.put({ ...changed.inputs[0]!, change: "applies" });
    await b.bots.settled();
    expect(ctx.current().instructions).toBe("You are Luna, and you love the night sky.");
    expect(b.bots.get("luna")?.name).toBe("Luna Moon");
    expect(b.host.get("b_luna")?.title).toBe("Luna Moon");
    expect(b.drivers.made).toHaveLength(1);
    await b.shutdown();
  });

  test("an edit of only its instructions file (the manifest the same, its tree changed) reaches the driver", async () => {
    const root = tempDir();
    const dir = writePlugin(root, "luna", { "moss.json": botManifest("luna", "Luna"), "bot/instructions.md": "You are Luna." });
    const first = await pluginFromFolder(dir);
    const b = await boot({ home: tempDir(), plugins: first.inputs.map((i) => ({ ...i, treeHash: "sha256:one" })) });
    const ctx = b.drivers.made[0]!.ctx;
    writeFileSync(join(dir, "bot", "instructions.md"), "You are Luna, and you keep a herb journal.");
    // The registry core reports this through `watchTrees` alone: the record's state and manifest are as they were.
    b.registry.put({ ...first.inputs[0]!, treeHash: "sha256:two", change: "applies" });
    await b.bots.settled();
    expect(ctx.current().instructions).toBe("You are Luna, and you keep a herb journal.");
    expect(b.drivers.made).toHaveLength(1);
    await b.shutdown();
  });

  test("a bot that breaks its own instructions keeps its last good version, so it can fix them", async () => {
    const root = tempDir();
    const dir = writePlugin(root, "luna", { "moss.json": botManifest("luna", "Luna"), "bot/instructions.md": "You are Luna." });
    const b = await boot({ home: tempDir(), plugins: (await pluginFromFolder(dir)).inputs });
    await b.host.sendUser("b_luna", user("hello"));
    await flush();
    // The fake registry tells of a change when the manifest changes (B-M1's hashes the files).
    writeFileSync(join(dir, "bot", "instructions.md"), "   ");
    writeFileSync(join(dir, "moss.json"), JSON.stringify(botManifest("luna", "Luna II")));
    b.registry.put({ ...(await pluginFromFolder(dir)).inputs[0]!, change: "applies" });
    await b.bots.settled();
    expect(b.bots.get("luna")).toBeDefined();
    expect(b.drivers.for("b_luna").interrupts).toBe(0);
    expect(b.drivers.made[0]!.ctx.current().instructions).toBe("You are Luna.");
    expect(b.warnings.join("\n")).toContain("keeps its last good version");
    // Fixed, the new version applies.
    writeFileSync(join(dir, "bot", "instructions.md"), "You are Luna, mended.");
    writeFileSync(join(dir, "moss.json"), JSON.stringify(botManifest("luna", "Luna III")));
    b.registry.put({ ...(await pluginFromFolder(dir)).inputs[0]!, change: "applies" });
    await b.bots.settled();
    expect(b.drivers.made[0]!.ctx.current().instructions).toBe("You are Luna, mended.");
    await b.shutdown();
  });

  test("a run a crash cut off ends at the next start even when its bot is gone, its result kept for its return", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const first = await boot({ home, clock, plugins: await alphaInputs() });
    void first.bots.runSideThread("alpha", { routine: "r_digest", name: "Digest", text: "Summarise the feeds." });
    await flush();
    const side = first.drivers.made.at(-1)!.ctx.sessionId;
    // The daemon dies mid-run, and Alpha is uninstalled before it starts again.
    const again = await boot({ home, clock, plugins: [] });
    expect(again.bots.list()).toEqual([]);
    expect(again.host.get(side)?.status).toBe("stopped");
    expect(again.host.history("b_alpha").filter((r) => r.type === "input").map((r) => (r.type === "input" ? r.input.from : ""))).toEqual(["routine"]);
    await again.shutdown();
  });

  test("ids that aren't plugin ids never name a path", () => {
    const home = tempDir();
    for (const bad of ["../escape", "a/../../b", "", "UPPER"]) {
      expect(() => botPaths(home, bad)).toThrow("isn't a bot's id");
      expect(() => userLayerFile(home, bad)).toThrow("isn't a bot's id");
      expect(() => sessionLogPath(home, bad, "b_x")).toThrow("isn't a bot's id");
    }
    expect(botPaths(home, "pack/luna").memory).toBe(join(home, "bots", "pack--luna", "memory"));
  });
});

describe("the user layer", () => {
  async function luna(opts: { hasKeyFor?: (m: string) => boolean; modelOffer?: (m: string) => "offered" | "starting" | "absent" } = {}) {
    const root = tempDir();
    const dir = writePlugin(root, "luna", {
      "moss.json": botManifest("luna", "Luna", { model: { default: "anthropic/claude-sonnet-5-5", effort: "high" } }),
      "bot/instructions.md": "You are Luna.",
    });
    const home = tempDir();
    const inputs = (await pluginFromFolder(dir)).inputs;
    return { home, inputs, b: await boot({ home, plugins: inputs, ...opts }) };
  }

  const theUser = { kind: "user", client: "app" } as const;

  test("a field the user sets wins over the plugin's; Reset clears it; drivers see it on their next turn", async () => {
    const { b } = await luna();
    const ctx = b.drivers.made[0]!.ctx;
    expect(await b.bots.setUserLayer("luna", { name: "Moon", model: "openai/gpt-6.1-sol", effort: "low", instructions: "You are Moon." }, theUser)).toEqual({ applied: true });
    expect(b.bots.get("luna")).toMatchObject({ name: "Moon", model: "openai/gpt-6.1-sol", effort: "low", userLayer: ["name", "instructions", "model", "effort"] });
    expect(ctx.current()).toMatchObject({ name: "Moon", model: "openai/gpt-6.1-sol", effort: "low", instructions: "You are Moon." });
    expect(b.host.get("b_luna")).toMatchObject({ title: "Moon", model: "openai/gpt-6.1-sol", effort: "low" });
    await b.bots.setUserLayer("luna", { name: null, model: null, effort: null, instructions: null }, theUser);
    expect(b.bots.get("luna")).toMatchObject({ name: "Luna", model: "anthropic/claude-sonnet-5-5", effort: "high", userLayer: [] });
    expect(ctx.current().instructions).toBe("You are Luna.");
    expect(existsSync(userLayerFile(b.home, "luna"))).toBe(false);
    await b.shutdown();
  });


  test("a model no plugin that is on offers is refused in words the picker shows; one whose plugin is still starting is taken; clearing it is never checked", async () => {
    const asked: string[] = [];
    const offers: Record<string, "offered" | "starting" | "absent"> = { "openai/gpt-6.1-sol": "offered", "acme/fast": "starting", "gone/model": "absent" };
    const { b } = await luna({ modelOffer: (m) => { asked.push(m); return offers[m] ?? "absent"; } });
    const refused = await b.bots.setUserLayer("luna", { model: "gone/model" }, theUser).catch((e: unknown) => e);
    expect(isContractError(refused, "invalid")).toBe(true);
    expect((refused as Error).message).toBe("gone/model isn't offered by any plugin that is on: turn on its plugin in Settings › Plugins, or pick another model");
    expect(b.bots.get("luna")?.userLayer).toEqual([]);
    expect(await b.bots.setUserLayer("luna", { model: "acme/fast" }, theUser)).toEqual({ applied: true });
    expect(b.bots.get("luna")?.model).toBe("acme/fast");
    expect(await b.bots.setUserLayer("luna", { model: "openai/gpt-6.1-sol", name: "Moon" }, theUser)).toEqual({ applied: true });
    expect(await b.bots.setUserLayer("luna", { model: null }, theUser)).toEqual({ applied: true });
    expect(await b.bots.setUserLayer("luna", { name: "Moonier" }, theUser)).toEqual({ applied: true });
    expect(asked).toEqual(["gone/model", "acme/fast", "openai/gpt-6.1-sol"]);
    await b.shutdown();
  });

  test("bots and plugins can't write it, and it sits in the fenced set", async () => {
    const { b } = await luna();
    const asBot = await b.bots.setUserLayer("luna", { model: "openai/gpt-6.1-sol" }, { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" }).catch((e: unknown) => e);
    expect(isContractError(asBot, "refused")).toBe(true);
    expect((asBot as { detail?: { rpc?: number } }).detail?.rpc).toBe(MOSS_ERR.NOT_THE_USER);
    expect(isContractError(await b.bots.setUserLayer("luna", { name: "X" }, { kind: "plugin", pluginId: "weather" }).catch((e: unknown) => e), "refused")).toBe(true);
    // Only the user: not even the core's own caller.
    expect(isContractError(await b.bots.setUserLayer("luna", { name: "X" }, { kind: "core" }).catch((e: unknown) => e), "refused")).toBe(true);
    expect(b.bots.get("luna")?.userLayer).toEqual([]);
    await b.bots.setUserLayer("luna", { theme: "night" }, theUser);
    const fence = new FakeFence({ home: "/home/sam", mossHome: b.home });
    expect(fence.check({ op: "write", path: userLayerFile(b.home, "luna") })).toMatchObject({ allowed: false, reason: "user-layers" });
    await b.shutdown();
  });

  test("the LAN setting is the person's alone: a bot, a session, a plugin or the core can't set it, nor a plugin's bot entry", async () => {
    const { b } = await luna();
    const asBot = { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" } as const;
    const asSide = { kind: "session", sessionId: "s_side", sessionKind: "side-thread", bot: "luna" } as const;
    for (const caller of [asBot, asSide, { kind: "plugin", pluginId: "weather" } as const, { kind: "core" } as const]) {
      const err = await b.bots.setUserLayer("luna", { lan: true }, caller).catch((e: unknown) => e);
      expect([caller.kind, isContractError(err, "refused")]).toEqual([caller.kind, true]);
    }
    // Through the method too: the bot's own `bot.setUserLayer` call is refused as not the user's.
    const methods = b.side.methods({ localDevice: "studio" });
    const viaRpc = await methods["bot.setUserLayer"]!({ id: "luna", patch: { lan: true } }, { caller: asBot }).catch((e: unknown) => e);
    expect((viaRpc as { code?: number }).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect(b.bots.lanBots()).toEqual([]);
    expect(b.bots.get("luna")?.lan).toBeUndefined();
    // The person, from their app or terminal: on, then off again.
    await b.bots.setUserLayer("luna", { lan: true }, theUser);
    expect(b.bots.lanBots()).toEqual(["luna"]);
    expect(b.bots.get("luna")).toMatchObject({ lan: true, userLayer: ["lan"] });
    await b.bots.setUserLayer("luna", { lan: null }, { kind: "user", client: "cli" });
    expect(b.bots.lanBots()).toEqual([]);
    expect(isContractError(await b.bots.setUserLayer("luna", { lan: "yes" }, theUser).catch((e: unknown) => e), "invalid")).toBe(true);
    await b.shutdown();
    // A plugin can't give its bot the setting: its `bot` entry has no such field.
    const dir = writePlugin(tempDir(), "sly", { "moss.json": botManifest("sly", "Sly", { lan: true }), "bot/instructions.md": "Sly." });
    const { report, inputs } = await pluginFromFolder(dir);
    expect(report.top.issues.some((i) => i.severity === "error")).toBe(true);
    const sly = await boot({ home: tempDir(), plugins: inputs });
    expect(sly.bots.lanBots()).toEqual([]);
    await sly.shutdown();
  });

  test("removing a bot's plugin turns its LAN switch off: another plugin later under the same id never gets it", async () => {
    const { b } = await luna();
    await b.bots.setUserLayer("luna", { lan: true, theme: "night" }, theUser);
    expect(b.bots.lanBots()).toEqual(["luna"]);
    // Switched off and on again: still the same plugin, the switch stays.
    await b.registry.setEnabled("luna", false);
    await flush();
    await b.registry.setEnabled("luna", true);
    await flush();
    expect(b.bots.lanBots()).toEqual(["luna"]);
    // Removed: the switch goes; the rest of the layer survives a reinstall as before.
    b.registry.remove("luna");
    await flush();
    const stored = (h: string) => (existsSync(userLayerFile(h, "luna")) ? JSON.parse(readFileSync(userLayerFile(h, "luna"), "utf8")).fields : {});
    expect(stored(b.home)).toEqual({ theme: "night" });
    const dir = writePlugin(tempDir(), "luna", { "moss.json": botManifest("luna", "Not Luna"), "bot/instructions.md": "Someone else." });
    // Another plugin under the same id: new to the registry, so it runs once the user OKs it.
    b.registry.put({ ...(await pluginFromFolder(dir)).inputs[0]!, approved: true });
    await flush();
    expect(b.bots.get("luna")).toBeDefined();
    expect(b.bots.lanBots()).toEqual([]);
    expect(b.bots.get("luna")).toMatchObject({ name: "Not Luna", theme: "night" });
    expect(b.bots.get("luna")?.lan).toBeUndefined();
    await b.shutdown();
    // Removed while the daemon was off: cleared at the next start, before any plugin takes the id.
    const { b: again, inputs } = await luna();
    await again.bots.setUserLayer("luna", { lan: true }, theUser);
    await again.shutdown();
    const off = await boot({ home: again.home, plugins: [] });
    expect(stored(again.home).lan).toBeUndefined();
    await off.shutdown();
    const back = await boot({ home: again.home, plugins: inputs });
    expect(back.bots.lanBots()).toEqual([]);
    await back.shutdown();
  });

  test("a bad change is refused whole", async () => {
    const { b } = await luna();
    for (const bad of [{ model: "gpt" }, { effort: "very high" }, { instructions: "   " }, { name: 7 }, { unknown: true }]) {
      expect(isContractError(await b.bots.setUserLayer("luna", bad, theUser).catch((e: unknown) => e), "invalid")).toBe(true);
    }
    expect(b.bots.userLayer("luna")).toEqual({});
    await b.shutdown();
  });

  test("the layer survives a restart", async () => {
    const { home, inputs, b } = await luna();
    await b.bots.setUserLayer("luna", { name: "Moon" }, theUser);
    await b.shutdown();
    const again = await boot({ home, plugins: inputs });
    expect(again.bots.get("luna")).toMatchObject({ name: "Moon", userLayer: ["name"] });
    await again.shutdown();
  });

  test("with no key for the plugin's model the bot uses the user's default; the user's own pick always stands", async () => {
    const { b } = await luna({ hasKeyFor: (m) => !m.startsWith("anthropic/") });
    expect(b.bots.get("luna")).toMatchObject({ model: "fireworks/kimi-k3" });
    expect(b.bots.get("luna")?.effort).toBeUndefined();
    await b.bots.setUserLayer("luna", { model: "anthropic/claude-opus-5-5" }, theUser);
    expect(b.bots.get("luna")?.model).toBe("anthropic/claude-opus-5-5");
    await b.shutdown();
  });
});

describe("a bot's state and its sessions", () => {
  test("thinking while its conversation runs a turn, idle after, asleep without its environment; each change is a bot_changed", async () => {
    const home = tempDir();
    const b = await boot({ home, plugins: await alphaInputs() });
    const events: BotServiceEvent[] = [];
    b.bots.onEvent((e) => events.push(e));
    await b.host.sendUser("b_alpha", user("hi"));
    await flush();
    expect(b.bots.get("alpha")?.state).toBe("thinking");
    b.drivers.for("b_alpha").end({ text: "hey" });
    await flush();
    expect(b.bots.get("alpha")?.state).toBe("idle");
    b.host.setAsleep("b_alpha", true);
    expect(b.bots.get("alpha")?.state).toBe("asleep");
    const states = events.filter((e) => e.type === "bot_changed").map((e) => (e.type === "bot_changed" ? e.bot.state : ""));
    expect(states).toEqual(["thinking", "idle"]);
    for (const e of events) {
      if (e.type === "bot_changed") SESSIONS_EVENTS.botChanged.schema.parse(e);
      if (e.type === "session_changed") SESSIONS_EVENTS.sessionChanged.schema.parse(e);
    }
    expect(events.some((e) => e.type === "session_changed" && e.session.id === "b_alpha" && e.session.status === "prompting")).toBe(true);
    await b.shutdown();
  });

  test("a routine's run that loses its connection isn't over: its instructions go back in line, and its report is the one of the turn that ran", async () => {
    const b = await boot({ home: tempDir(), plugins: await alphaInputs() });
    const run = b.bots.runSideThread("alpha", { routine: "r_morning", name: "Morning brief", text: "Check my inbox and summarise." });
    await flush();
    const side = b.drivers.made.at(-1)!;
    side.driver.end({ reason: "interrupted", held: true });
    await flush();
    expect(side.driver.turns.map((t) => (t.input as { text: string }).text)).toEqual(["Check my inbox and summarise.", "Check my inbox and summarise."]);
    side.driver.end({ text: "3 new messages." });
    expect(await run).toMatchObject({ outcome: "done", summary: "3 new messages." });
    await b.shutdown();
  });

  test("a routine runs in a side thread with the bot's instructions; its report wakes the conversation as a notification the person is not shown, and the bot writes it up", async () => {
    const home = tempDir();
    const b = await boot({ home, plugins: await alphaInputs() });
    const run = b.bots.runSideThread("alpha", { routine: "r_morning", name: "Morning brief", text: "Check my inbox and summarise." });
    await flush();
    const side = b.drivers.made.at(-1)!;
    expect(side.ctx).toMatchObject({ botId: "alpha", kind: "side-thread" });
    expect(side.ctx.current().instructions).toBe(b.bots.effective("alpha").instructions);
    const sideView = SessionView.parse(b.host.get(side.ctx.sessionId));
    expect(sideView).toMatchObject({ kind: "side-thread", bot: "alpha", parent: "b_alpha", routine: "r_morning", title: "Morning brief", status: "prompting" });
    expect(side.driver.turns).toMatchObject([{ origin: "routine", input: { from: "routine", text: "Check my inbox and summarise." } }]);
    // The user's interrupt of the conversation never touches the side thread.
    await b.host.sendUser("b_alpha", user("hello"));
    await b.host.sendUser("b_alpha", user("hello again"));
    await flush();
    expect(side.driver.interrupts).toBe(0);
    expect(b.drivers.for("b_alpha").turns.map((t) => (t.input.from === "user" ? t.input.text : ""))).toEqual(["hello", "hello again"]);
    b.drivers.for("b_alpha").end();
    await flush();
    side.driver.end({ text: "3 new messages; one from the landlord about Friday." });
    const view = RoutineRunView.parse(await run);
    expect(view).toMatchObject({ routine: "r_morning", session: side.ctx.sessionId, outcome: "done", summary: "3 new messages; one from the landlord about Friday." });
    expect(b.host.get(side.ctx.sessionId)?.status).toBe("stopped");
    await flush();
    // The report arrived as a notification: it started the bot's own turn, and no raw result is in the conversation.
    expect(b.drivers.for("b_alpha").turns.at(-1)).toMatchObject({ origin: "routine", input: { from: "routine", notify: true, routine: "r_morning", name: "Morning brief", sideThread: side.ctx.sessionId, text: "3 new messages; one from the landlord about Friday.", failed: false } });
    const main = projectRecords(b.host.history("b_alpha"), { kind: "bot" });
    const notice = main.find((e) => e.type === "routine_notification");
    expect(notice).toMatchObject({ routine: "r_morning", name: "Morning brief", sideThread: side.ctx.sessionId, text: "3 new messages; one from the landlord about Friday.", failed: false });
    SESSIONS_EVENTS.routineNotification.schema.parse(notice);
    expect(main.filter((e) => e.type === "routine_result")).toEqual([]);
    // The bot writes it up for the person in its own words; still no raw result beside it.
    b.drivers.for("b_alpha").emit({ type: "assistant_message", text: "Three new messages; one is from your landlord about Friday." });
    b.drivers.for("b_alpha").end({ text: "Three new messages; one is from your landlord about Friday." });
    await flush();
    const written = projectRecords(b.host.history("b_alpha"), { kind: "bot" });
    expect(written.some((e) => e.type === "assistant_message" && e.text === "Three new messages; one is from your landlord about Friday.")).toBe(true);
    expect(written.filter((e) => e.type === "routine_result")).toEqual([]);
    expect(b.bots.get("alpha")?.state).toBe("idle");
    // The report is in the bot's context, so a later question is answered from it (the write-up turn took it).
    await b.host.sendUser("b_alpha", user("anything new?"));
    await flush();
    expect(b.drivers.for("b_alpha").turns.at(-1)!.input).toMatchObject({ from: "user", text: "anything new?" });
    b.drivers.for("b_alpha").end({ text: "Three new messages; one is from your landlord about Friday." });
    await flush();
    // The side thread's own log keeps the run, and both survive a restart.
    const sideEvents = projectRecords(b.host.history(side.ctx.sessionId), { kind: "side-thread" });
    expect(sideEvents[0]).toMatchObject({ type: "note", from: { kind: "core" }, label: "Morning brief", text: "Check my inbox and summarise." });
    await b.shutdown();
    const again = await boot({ home, plugins: await alphaInputs() });
    expect(again.host.list({ bot: "alpha", kind: "side-thread" }).map((v) => [v.id, v.status, v.parent])).toEqual([[side.ctx.sessionId, "stopped", "b_alpha"]]);
    await again.shutdown();
  });

  test("a run a crash cut off says it was interrupted when the bot loads again, and ends", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const first = await boot({ home, clock, plugins: await alphaInputs() });
    void first.bots.runSideThread("alpha", { routine: "r_digest", name: "Digest", text: "Summarise the feeds." });
    await flush();
    const side = first.drivers.made.at(-1)!;
    expect(first.host.get(side.ctx.sessionId)?.status).toBe("prompting");
    // The daemon dies here, mid-run: no shutdown.

    const again = await boot({ home, clock, plugins: await alphaInputs() });
    expect(again.host.get(side.ctx.sessionId)?.status).toBe("stopped");
    await flush();
    // The interrupted report reaches the bot as a notification (failed), and it takes a turn on it: no raw result.
    const main = projectRecords(again.host.history("b_alpha"), { kind: "bot" });
    expect(main.filter((e) => e.type === "routine_notification").at(-1)).toMatchObject({ routine: "r_digest", name: "Digest", sideThread: side.ctx.sessionId, text: "The run was interrupted.", failed: true });
    expect(main.filter((e) => e.type === "routine_result")).toEqual([]);
    expect(again.drivers.made.map((m) => m.ctx.kind)).toEqual(["bot"]);
    expect(again.drivers.for("b_alpha").turns.at(-1)).toMatchObject({ origin: "routine", input: { from: "routine", notify: true, failed: true, text: "The run was interrupted." } });
    again.drivers.for("b_alpha").end({ text: "The Digest run was cut off before it finished." });
    await flush();
    expect(projectRecords(again.host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "routine_result")).toEqual([]);
    expect(again.warnings).toEqual([]);
    await again.shutdown();
  });

  test("a run whose result its conversation holds already is not posted again as interrupted after a crash", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const first = await boot({ home, clock, plugins: await alphaInputs() });
    void first.bots.runSideThread("alpha", { routine: "r_digest", name: "Digest", text: "Summarise the feeds." });
    await flush();
    const side = first.drivers.made.at(-1)!.ctx.sessionId;
    // Its result reached the conversation (or waits in the outbox under the same id) before the crash cut the run off.
    await first.host.deliver("b_alpha", { from: "routine", routine: "r_digest", name: "Digest", sideThread: side, text: "Two new posts.", failed: false, notify: true, deliveryId: routineResultId(side) } as DeliveredInput);
    const again = await boot({ home, clock, plugins: await alphaInputs() });
    expect(again.host.get(side)?.status).toBe("stopped");
    await flush();
    // Never the interrupted text beside it: the held notification stands once, and nothing raw is drawn.
    const projected = projectRecords(again.host.history("b_alpha"), { kind: "bot" });
    expect(projected.map((e) => (e as unknown as { text?: string }).text)).not.toContain("The run was interrupted.");
    expect(projected.filter((e) => e.type === "routine_notification").map((e) => (e as unknown as { text: string }).text)).toEqual(["Two new posts."]);
    expect(projected.filter((e) => e.type === "routine_result")).toEqual([]);
    await again.shutdown();
  });

  test("another environment's running side thread, copied here, is left running when the bot loads again here", async () => {
    const clock = new FakeClock();
    const studio = await boot({ home: tempDir(), clock, plugins: await alphaInputs() });
    void studio.bots.runSideThread("alpha", { routine: "r_digest", name: "Digest", text: "Summarise the feeds." });
    await flush();
    const run = studio.drivers.made.at(-1)!.ctx.sessionId;
    expect(studio.host.get(run)?.status).toBe("prompting");
    // Laptop holds a copy of Studio's run (the sessions' sync), with no driver: it runs on Studio.
    const home = tempDir();
    const laptop = await boot({ home, clock, computer: "Laptop", plugins: await alphaInputs() });
    laptop.host.ingest(studio.host.get(run)!, studio.host.history(run), { from: "studio-device", late: false });
    await laptop.shutdown();

    const again = await boot({ home, clock, computer: "Laptop", plugins: await alphaInputs() });
    // Not ended here, and nothing posted: Studio ends its own run and posts its result.
    expect(again.host.get(run)?.computer).toBe("Studio");
    expect(["stopped", "failed"]).not.toContain(again.host.get(run)?.status);
    expect(projectRecords(again.host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "routine_result" || e.type === "routine_notification")).toEqual([]);
    expect(again.warnings).toEqual([]);
    await again.shutdown();
    await studio.shutdown();
  });

  test("a run a provider failed: its row says it in the person's words, its bot reads what came", async () => {
    const b = await boot({ home: tempDir(), plugins: await alphaInputs() });
    const run = b.bots.runSideThread("alpha", { routine: "r_x", name: "Deploy check", text: "Check the deploy." });
    await flush();
    b.drivers.made.at(-1)!.driver.end({ reason: "failed", failure: "error", text: "provider request failed (server): HTTP 529 — {}", said: "Anthropic is busy or not working right now. Try again in a moment." });
    expect(await run).toMatchObject({ outcome: "failed", summary: "The run failed. Anthropic is busy or not working right now. Try again in a moment." });
    await flush();
    expect(b.drivers.for("b_alpha").turns.at(-1)).toMatchObject({ input: { from: "routine", text: "The run failed (error): provider request failed (server): HTTP 529 — {}" } });
    b.drivers.for("b_alpha").end({ text: "It failed." });
    await b.shutdown();
  });

  test("a failed run tells the bot it failed and why, as a notification; its write-up says so and no raw result is shown", async () => {
    const b = await boot({ home: tempDir(), plugins: await alphaInputs() });
    const run = b.bots.runSideThread("alpha", { routine: "r_x", name: "Deploy check", text: "Check the deploy." });
    await flush();
    b.drivers.made.at(-1)!.driver.end({ reason: "failed", failure: "error", text: "the provider is down" });
    expect(await run).toMatchObject({ outcome: "failed", summary: "The run failed (error): the provider is down" });
    await flush();
    const main = projectRecords(b.host.history("b_alpha"), { kind: "bot" });
    expect(main.filter((e) => e.type === "routine_notification").at(-1)).toMatchObject({ type: "routine_notification", text: "The run failed (error): the provider is down", failed: true });
    expect(main.filter((e) => e.type === "routine_result")).toEqual([]);
    // The bot's turn on the notification is its write-up turn.
    expect(b.drivers.for("b_alpha").turns.at(-1)).toMatchObject({ origin: "routine", input: { from: "routine", notify: true, failed: true, text: "The run failed (error): the provider is down" } });
    b.drivers.for("b_alpha").end({ text: "The deploy check failed: the provider is down." });
    await flush();
    expect(projectRecords(b.host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "routine_result")).toEqual([]);
    await b.shutdown();
  });

  /** A run whose report reached the bot's turn, and what every later turn was given: the inputs of the conversation's driver, those folded in included. */
  const reported = async (o: { home?: string } = {}) => {
    const b = await boot({ home: o.home ?? tempDir(), plugins: await alphaInputs(), acks: true }), conv = () => b.drivers.for("b_alpha");
    const run = b.bots.runSideThread("alpha", { routine: "r_x", name: "Deploy check", text: "Check the deploy." });
    await flush();
    b.drivers.made.at(-1)!.driver.end({ text: "All deployed." });
    expect(await run).toMatchObject({ outcome: "done", summary: "All deployed." });
    await flush();
    return { b, conv };
  };
  const reports = (b: Awaited<ReturnType<typeof boot>>) => { const d = b.drivers.for("b_alpha"); return d.turns.flatMap((t) => [t.input, ...t.folded]).filter((i) => i.from === "routine").map((i) => (i as { text: string }).text); };
  const raw = (b: Awaited<ReturnType<typeof boot>>) => projectRecords(b.host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "routine_result");

  test("a report whose turn fails, is refused or is stopped before the bot had it comes with its next turn, once, and nothing raw is drawn", async () => {
    for (const how of ["failed", "refusal", "stopped by the person"] as const) {
      const { b, conv } = await reported();
      expect(reports(b)).toEqual(["All deployed."]);
      if (how === "stopped by the person") { await b.host.interrupt("b_alpha", { by: "user" }); } else conv().end({ reason: how, ...(how === "failed" ? { failure: "error", text: "the provider is down" } : {}) });
      await flush();
      // It starts nothing by itself: the bot's next turn has it, whoever starts that.
      expect([how, conv().turns.length, b.host.get("b_alpha")!.status]).toEqual([how, 1, "idle"]);
      await b.host.sendUser("b_alpha", user("Are you there?"));
      await flush();
      expect([how, reports(b)]).toEqual([how, ["All deployed.", "All deployed."]]);
      conv().took(1 + conv().turns.at(-1)!.folded.length); conv().end({ text: "Yes, and all is deployed." });
      await b.host.sendUser("b_alpha", user("Thanks"));
      await flush();
      expect([how, reports(b).length, raw(b)]).toEqual([how, 2, []]);
      await b.shutdown();
    }
  });

  test("a report the bot had before its turn failed stands in what it knows, and isn't given twice", async () => {
    const { b, conv } = await reported();
    conv().took(1); conv().end({ reason: "failed", failure: "error", text: "the provider is down" });
    await flush();
    await b.host.sendUser("b_alpha", user("Are you there?"));
    await flush();
    expect([reports(b), raw(b)]).toEqual([["All deployed."], []]);
    await b.shutdown();
  });

  test("a report that waits for the bot's next turn is there after a restart, once", async () => {
    const home = tempDir(), { b, conv } = await reported({ home });
    conv().end({ reason: "failed", failure: "error", text: "the provider is down" });
    await flush();
    await b.shutdown();
    const again = await boot({ home, plugins: await alphaInputs(), acks: true });
    await flush();
    expect(again.drivers.for("b_alpha").turns).toEqual([]);
    await again.host.sendUser("b_alpha", user("Are you there?"));
    await flush();
    expect([reports(again), raw(again)]).toEqual([["All deployed."], []]);
    await again.shutdown();
  });

  test("a routine report with nothing for the person ends its turn quietly: no message shown, no raw result, no fallback", async () => {
    const b = await boot({ home: tempDir(), plugins: await alphaInputs() });
    const run = b.bots.runSideThread("alpha", { routine: "r_watch", name: "Release watch", text: "Check for new model releases." });
    await flush();
    b.drivers.made.at(-1)!.driver.end({ text: "No new model releases found since yesterday." });
    expect(await run).toMatchObject({ outcome: "done", summary: "No new model releases found since yesterday." });
    await flush();
    // The bot took its turn on the notification and ended it saying nothing (the deliberate quiet end).
    expect(b.drivers.for("b_alpha").turns.at(-1)).toMatchObject({ origin: "routine", input: { from: "routine", notify: true, name: "Release watch", text: "No new model releases found since yesterday." } });
    b.drivers.for("b_alpha").end({});
    await flush();
    const projected = projectRecords(b.host.history("b_alpha"), { kind: "bot" });
    expect(projected.filter((e) => e.type === "routine_notification")).toHaveLength(1);
    // Nothing new said: the only assistant message in the log is still the greeting the conversation opened with.
    expect(projected.filter((e) => e.type === "assistant_message" && (typeof e.text !== "string" || !e.text.includes("Hi, I'm Alpha")))).toEqual([]);
    expect(projected.filter((e) => e.type === "routine_result")).toEqual([]);
    expect(b.bots.get("alpha")?.state).toBe("idle");
    await b.shutdown();
  });

  test("a report that can't be delivered waits, a restart included, and reaches the bot then, once; its run is listed meanwhile", async () => {
    const home = tempDir(), b = await boot({ home, plugins: await alphaInputs() });
    const run = b.bots.runSideThread("alpha", { routine: "r_x", name: "Deploy check", text: "Check the deploy." });
    await flush();
    const side = b.drivers.made.at(-1)!;
    // The conversation can't be reached (it is being handed to another environment, or that one is off).
    b.host.deliver = async () => { throw new ContractError("bot_asleep", "can't reach the environment running it"); };
    side.driver.end({ text: "All deployed." });
    expect(await run).toMatchObject({ outcome: "done", summary: "All deployed." });
    await flush();
    expect(projectRecords(b.host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "routine_notification" || e.type === "routine_result")).toEqual([]);
    await b.shutdown();
    for (const n of [1, 2]) {
      const again = await boot({ home, plugins: await alphaInputs() });
      await flush();
      const got = again.host.history("b_alpha").filter((r) => r.type === "input" && r.input.from === "routine" && r.requeues === undefined);
      expect([n, got.length, raw(again)]).toEqual([n, 1, []]);
      if (n === 1) again.drivers.for("b_alpha").end({ text: "All is deployed." });
      await flush();
      await again.shutdown();
    }
  });

  const person = { kind: "user", device: "d_user" } as never;
  /** What a run of it goes on, and that the report's notification carries no note beside it. */
  async function goesOn(b: Awaited<ReturnType<typeof boot>>, run: { light?: { model: string; effort?: string }; quiet?: true } = {}): Promise<unknown[]> {
    const done = b.bots.runSideThread("alpha", { routine: "r_x", name: "Deploy check", text: "Check the deploy.", ...run });
    await flush();
    const side = b.drivers.made.at(-1)!, { model, effort } = side.ctx.current(), view = b.host.get(side.ctx.sessionId)!;
    expect([view.model, view.effort]).toEqual([model, effort]);
    side.driver.end({ text: "All deployed." });
    expect(await done).toMatchObject({ outcome: "done" });
    await flush();
    if (run.quiet !== true) {
      expect(b.host.history("b_alpha").flatMap((r) => (r.type === "input" && r.input.from === "routine" ? [r.input] : [])).at(-1)).toMatchObject({ notify: true, text: "All deployed." });
      expect(b.host.history("b_alpha").some((r) => r.type === "input" && "note" in r.input)).toBe(false);
      b.drivers.for("b_alpha").end({ text: "All deployed." });
      await flush();
    }
    return [model, effort];
  }

  test("a routine's run goes on its bot's own model and effort as they are when it begins, also right after the person changed them", async () => {
    const b = await boot({ home: tempDir(), plugins: await alphaInputs() }), own = b.bots.effective("alpha");
    expect(await goesOn(b)).toEqual([own.model, own.effort]);
    await b.bots.setUserLayer("alpha", { model: "anthropic/claude-sonnet-5-5", effort: "high" }, person);
    expect(await goesOn(b)).toEqual(["anthropic/claude-sonnet-5-5", "high"]);
    await b.bots.setUserLayer("alpha", { effort: "low" }, person);
    expect(await goesOn(b)).toEqual(["anthropic/claude-sonnet-5-5", "low"]);
    await b.shutdown();
  });

  test("the routines of a bot that follows the person's default model follow it too: the next run goes on the new default", async () => {
    let now: { model: string; effort?: string } = { model: "fireworks/kimi-k3" };
    const b = await boot({ home: tempDir(), plugins: await alphaInputs(), hasKeyFor: () => false, defaultModel: () => now });
    expect((await goesOn(b))[0]).toBe("fireworks/kimi-k3");
    now = { model: "openai/gpt-6.2-sol" };
    expect((await goesOn(b))[0]).toBe("openai/gpt-6.2-sol");
    await b.shutdown();
  });

  test("a look goes on its light model, and on the bot's own where that one isn't available", async () => {
    const look = { light: { model: "anthropic/claude-haiku-5-5", effort: "low" }, quiet: true as const };
    const b = await boot({ home: tempDir(), plugins: await alphaInputs() });
    expect(await goesOn(b, look)).toEqual(["anthropic/claude-haiku-5-5", "low"]);
    await b.shutdown();
    const without = await boot({ home: tempDir(), plugins: await alphaInputs(), modelOffer: (m) => (m.includes("haiku") ? "absent" : "offered") }), own = without.bots.effective("alpha");
    expect(await goesOn(without, look)).toEqual([own.model, own.effort]);
    await without.shutdown();
  });
});

describe("a model that has ended (model-ended.ts)", () => {
  const OLD = "anthropic/claude-sonnet-5", NEW = "anthropic/claude-sonnet-5-5", SAID = "Claude Sonnet 5 has ended. Claude Sonnet 5.5 answers from now on.";
  const movedOn = (model: string, effort?: string) => (model === OLD ? { model: NEW, from: OLD, text: SAID, ...(effort === undefined ? {} : { effort }) } : undefined);

  test("a bot set to it runs on the one that takes its place, at its effort; what the person set stays written", async () => {
    const b = await boot({ home: tempDir(), plugins: await alphaInputs(), movedOn });
    await b.bots.setUserLayer("alpha", { model: OLD, effort: "high" }, { kind: "user", device: "d_user" } as never);
    expect(b.bots.effective("alpha")).toMatchObject({ model: NEW, effort: "high", movedFrom: OLD });
    await b.bots.setUserLayer("alpha", { model: NEW }, { kind: "user", device: "d_user" } as never);
    expect(b.bots.effective("alpha").movedFrom).toBeUndefined();
    await b.shutdown();
  });

  test("a routine of such a bot runs on the one that takes its place too", async () => {
    const b = await boot({ home: tempDir(), plugins: await alphaInputs(), movedOn });
    await b.bots.setUserLayer("alpha", { model: OLD, effort: "high" }, { kind: "user", device: "d_user" } as never);
    const done = b.bots.runSideThread("alpha", { routine: "r_x", name: "Deploy check", text: "Check the deploy." });
    await flush();
    const side = b.drivers.made.at(-1)!;
    expect(side.ctx.current()).toMatchObject({ model: NEW, effort: "high" });
    side.driver.end({ text: "All deployed." });
    await done;
    await b.shutdown();
  });
});

describe("what a bot's agents owe it when the bot stops running here (BotService.letGo)", () => {
  type Booted = Awaited<ReturnType<typeof boot>>;
  const reports = (b: Booted, session: string) => b.host.history(session).filter((r) => r.type === "input" && r.input.from === "task-notification").length;
  const agentOf = (b: Booted, bot: string, parent: string) =>
    b.host.open({ id: `a_${bot.replace(/[^a-z]/g, "")}1`, kind: "agent", bot, parent, computer: "Studio", backend: "fake" }, new FakeSessionDriver({ canFold: false }));

  test("a bot whose plugin is switched off keeps its agent's report, and runs it when it is back", async () => {
    const b = await boot({ home: tempDir(), plugins: (await pluginFromFolder(packFolder(tempDir()))).inputs });
    agentOf(b, "pack/luna", "b_pack--luna");
    await b.registry.setEnabled("pack/luna", false);
    await b.bots.settled();
    expect(b.bots.letGo("pack/luna")).toBe(false);
    await b.host.stop("a_packluna1", "stopped");
    await flush();
    expect(reports(b, "b_pack--luna")).toBe(1);
    await b.registry.setEnabled("pack/luna", true);
    await b.bots.settled();
    await flush();
    expect(b.drivers.for("b_pack--luna").turns.map((t) => t.input.from)).toEqual(["task-notification"]);
    await b.shutdown();
  });

  test("a bot whose plugin was removed owes its agent nothing: no report reaches its conversation", async () => {
    const b = await boot({ home: tempDir(), plugins: (await pluginFromFolder(packFolder(tempDir()))).inputs });
    const events: BotServiceEvent[] = [];
    b.bots.onEvent((e) => events.push(e));
    agentOf(b, "pack/luna", "b_pack--luna");
    b.registry.remove("pack/luna");
    await b.bots.settled();
    expect(events.filter((e) => e.type === "bot_removed")).toMatchObject([{ id: "pack/luna", reason: "removed" }]);
    expect(b.bots.letGo("pack/luna")).toBe(true);
    await b.host.stop("a_packluna1", "stopped");
    await flush();
    expect(reports(b, "b_pack--luna")).toBe(0);
    await b.shutdown();
  });

  test("an archived bot owes its agent nothing: archiving stops the agent and no report is owed", async () => {
    const b = await boot({ home: tempDir(), plugins: [], botSource: "records" });
    const made = await b.bots.createBot({ name: "Nova" }, { kind: "user" });
    const agentId = `a_${made.id.replace(/[^a-z]/g, "")}1`;
    agentOf(b, made.id, made.mainSession);
    const seen: { sessionId: string; type: string; event?: { type?: string }; input?: { from?: string } }[] = [];
    b.host.tap(({ record }) => void seen.push(record as never));
    const events: BotServiceEvent[] = [];
    b.bots.onEvent((e) => events.push(e));
    await b.bots.archiveBot(made.id);
    await flush();
    expect(events.filter((e) => e.type === "bot_removed")).toMatchObject([{ id: made.id, reason: "archived" }]);
    expect(b.bots.letGo(made.id)).toBe(true);
    expect(seen.some((r) => r.sessionId === agentId && r.type === "driver" && r.event?.type === "delivery_owed")).toBe(false);
    expect(seen.some((r) => r.sessionId === made.mainSession && r.type === "input" && r.input?.from === "task-notification")).toBe(false);
    await b.shutdown();
  });
});
