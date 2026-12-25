// The tool setting's row (spec §6.7, lane TS), headless, on the real path, with the tool of a plugin that isn't MOSS's own
// (acceptance-echo's `Echo`). Its manifest asks to be always loaded, which only the person decides: with nothing chosen it is on
// demand (it reaches the model deferred, and the bot loads it through `Glossary` before calling it). The person's "always"
// (`tool.setAvailability`, the very call Settings' Tools tab makes) loads it from the start, with no `Glossary` call; on demand
// again holds it back once the conversation starts over; off, the bot can no longer call it (the request the model gets lists no
// such tool, and the scripted model, asked to call it, finds none). The row ends with the tool set back to on demand.
//
// The Settings control itself (its radios and the declared default marked) is the settings plugin's own test
// (plugins/moss/plugins/settings/test/settings.test.tsx); this row proves the engine's half on a real daemon and a real
// bot session, and that the answer to the user's own press reaches the very next turn with no restart.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { callTurn, fail, until, type ExampleCtx } from "./example-steps";

export const TOOL_SETTING_STEP = "a plugin's tool that asks to be always loaded is on demand until the person sets it to always; set off in the user's Tools settings: the bot is no longer offered it; set to on demand, the bot finds and loads it through Glossary before calling it; set to always on, it is offered at once and called with no Glossary; the rows read each value beside the plugin's declared default, and the permission is untouched";

const PLUGIN = "acceptance-echo";
const PONG = "acceptance-echo-pong";

interface Row { name: string; permission: string; availability?: string; declared?: string }
type Offered = { name: string; defer_loading?: boolean }[];

/** What the scripted model's first request since `from` offered of `Echo`: whether it was in the tools it may call (the
 *  request's `tools` and the additions and removals the conversation carries, as the fake works them out), and whether the
 *  request lists it deferred (`defer_loading`: found and loaded through `Glossary`). Also whether `Glossary` was called. */
function offeredEcho(ctx: ExampleCtx, from: number): { listed: boolean; deferred: boolean; glossary: boolean } {
  const mine = ctx.requests().slice(from);
  const first = mine[0];
  const echo = (((first?.body as { tools?: Offered } | undefined)?.tools) ?? []).find((t) => t.name.endsWith("__Echo"));
  const deferred = echo?.defer_loading === true;
  return { listed: (first?.tools ?? []).some((t) => t.endsWith("__Echo")) || deferred, deferred, glossary: mine.some((r) => r.toolUse?.endsWith("Glossary") === true) };
}

/** What each request since `from` said of `Echo`, for a failure message: the number of tools it declared, whether `Echo` was
 *  declared (deferred or not) and callable, and whether the conversation carried a start of its tool list. */
function requestShapes(ctx: ExampleCtx, from: number): string {
  return ctx.requests().slice(from).map((r) => {
    const declared = ((r.body as { tools?: Offered } | undefined)?.tools ?? []);
    const echo = declared.find((t) => t.name.endsWith("__Echo"));
    return `${declared.length} declared, Echo ${echo === undefined ? "not declared" : echo.defer_loading === true ? "declared deferred" : "declared"}, ${(r.tools ?? []).some((t) => t.endsWith("__Echo")) ? "callable" : "not callable"}`;
  }).join("; ");
}

/** Whether the first request since `from` leaves `Echo` among the tools the model may call: the request's `tools` with the
 *  conversation's additions and removals applied (a tool taken away by a removal stays declared in `tools`, which is why the
 *  declaration alone says nothing about whether it is offered). */
function callableEcho(ctx: ExampleCtx, from: number): boolean {
  return (ctx.requests()[from]?.tools ?? []).some((t) => t.endsWith("__Echo"));
}

export async function installed(ctx: ExampleCtx): Promise<boolean> {
  return ctx.rpc.request("plugin.get", { id: PLUGIN }).then(() => true, () => false);
}

/** The fixture plugin, installed from its folder and OK'd over RPC when this run's home doesn't have it already (a shard
 *  of its own has none; the full run's step 4 left it). Answers whether this step installed it. */
export async function ensurePlugin(ctx: ExampleCtx): Promise<boolean> {
  if (await installed(ctx)) return false;
  // The registry takes a folder named for the plugin's id, so the copy has the id for its name, under a folder of its own.
  const parent = join(ctx.root, "plugin-src", "tool-setting");
  const folder = join(parent, PLUGIN);
  mkdirSync(parent, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures", PLUGIN), folder, { recursive: true });
  // The hook's and the stdio server's targets, which nothing here uses: a port nothing listens on, a path of the run's own.
  writeFileSync(join(folder, "hooks", "targets"), `9\n${join(ctx.root, "tool-setting-hook-escape")}\n${process.platform === "darwin" ? "" : "unfenced\n"}`);
  writeFileSync(join(folder, "stdio", "targets"), `9\n${join(ctx.root, "tool-setting-stdio-escape")}\n${process.platform === "darwin" ? "" : "unfenced\n"}`);
  const r = await ctx.rpc.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
  const card = await until("the fixture plugin's OK card", 30_000, async () => {
    const all = await ctx.rpc.request<{ cards: { id: string; pluginId?: string }[] }>("card.list");
    return all.cards.find((k) => (r.card !== undefined && k.id === r.card) || k.pluginId === r.id);
  });
  await ctx.approveCard(card.id);
  await until("the fixture plugin running after its OK", 60_000, async () => {
    const s = (await ctx.rpc.request<{ plugin?: { state?: string } }>("plugin.get", { id: PLUGIN }).catch(() => undefined))?.plugin?.state;
    return s === "running" || s === "enabled" ? true : undefined;
  });
  return true;
}

export async function toolSettingStep(ctx: ExampleCtx, session: string): Promise<string> {
  const made = await ensurePlugin(ctx);
  const done: string[] = [];
  try {
    // The tool's server as a bot names it, from the Tools tab's own list: no guessing of the key.
    const read = async (): Promise<{ server: string; echo: Row }> => {
      const r = await ctx.rpc.request<{ plugins: { pluginId: string; server: string; tools: Row[] }[] }>("tool.permissions", {});
      const p = r.plugins.find((x) => x.pluginId === PLUGIN && x.tools.some((t) => t.name === "Echo"));
      if (p === undefined) return fail(`tool.permissions lists no Echo tool for ${PLUGIN}`);
      return { server: p.server, echo: p.tools.find((t) => t.name === "Echo")! };
    };
    const setTo = async (server: string, availability: "off" | "on-demand" | "always"): Promise<void> => {
      await ctx.rpc.request("tool.setAvailability", { server, tool: "Echo", availability });
      const now = (await read()).echo;
      if (now.availability !== availability) fail(`after setting ${availability} the row reads ${now.availability ?? "no availability"}`);
    };

    // With nothing chosen: on demand, though its manifest asks for more; the permission is the default, ask.
    // Its server lists its tools a moment after the OK (the plugin host starts it then), so the first read waits for them.
    const start = await until("the fixture plugin's tools in the Tools list", 60_000, async () => {
      const r = await ctx.rpc.request<{ plugins: { pluginId: string; tools: { name: string }[] }[] }>("tool.permissions", {});
      return r.plugins.some((x) => x.pluginId === PLUGIN && x.tools.some((t) => t.name === "Echo")) ? read() : undefined;
    });
    const { server } = start;
    // The conversation starts over: a compaction opens a new tool epoch, where a setting is whole. It holds more exchanges than a
    // compaction keeps (the runtime's four-pair retention window) before each, whatever ran on it before: one that keeps the
    // conversation's first message keeps the tool list it started with. Its own plain turns, so the row doesn't lean on others.
    const startOver = async (): Promise<void> => {
      for (let i = 0; i < 6; i++) await ctx.turn(session, `ACCEPTANCE-REPLY: the tool setting's row goes on (${i + 1})`, 150_000);
      await ctx.rpc.request("session.compact", { id: session }, 150_000);
    };
    if (start.echo.declared !== "on-demand" || start.echo.availability !== "on-demand" || start.echo.permission !== "ask") {
      fail(`Echo's row with nothing chosen reads declared ${start.echo.declared}, availability ${start.echo.availability}, permission ${start.echo.permission}; it isn't MOSS's own, so on demand and ask`);
    }
    await startOver();
    let from = ctx.requests().length;
    const base = await callTurn(ctx, session, "Echo", { text: "default" });
    if (!base.result.text.includes(PONG) || base.result.isError) fail(`the default call answered ${base.result.text.slice(0, 160)}`);
    const baseOffer = offeredEcho(ctx, from);
    if (!baseOffer.deferred) fail(`with nothing chosen Echo was ${baseOffer.listed ? "offered loaded" : "not listed"}; a plugin that isn't MOSS's own doesn't load itself`);
    if (!baseOffer.glossary) fail("with nothing chosen the bot called Echo without loading it through Glossary first");
    done.push("by default it is on demand, whatever its manifest asks: deferred, loaded through Glossary, answered");

    // The person's own "always" for it: in every request from the start, loaded, and called with no Glossary.
    await setTo(server, "always");
    await startOver();
    from = ctx.requests().length;
    const chosen = await callTurn(ctx, session, "Echo", { text: "chosen" });
    const chosenOffer = offeredEcho(ctx, from);
    if (!chosenOffer.listed || chosenOffer.deferred) fail(`set to always by the person, Echo was ${chosenOffer.listed ? "deferred" : "not offered"} (${requestShapes(ctx, from)})`);
    if (chosenOffer.glossary) fail("set to always by the person, the bot still went through Glossary before calling Echo");
    if (!chosen.result.text.includes(PONG) || chosen.result.isError) fail(`the call with the person's always answered ${chosen.result.text.slice(0, 160)}`);
    done.push("the person's always: offered loaded from the start, answered with no Glossary");

    // On demand, for the conversation that already has the tool: it keeps it until the conversation starts over (the agent
    // SDK's tool epoch: what the model may call changes by entries in the transcript, and an eager tool it holds is not taken
    // back by a setting that only defers it). The call still answers, and no request of it is refused by the provider
    // (`callTurn` fails on a 400). The Settings row says as much.
    await setTo(server, "on-demand");
    const fromKept = ctx.requests().length;
    const kept =await callTurn(ctx, session, "Echo", { text: "kept" });
    if (!kept.result.text.includes(PONG) || kept.result.isError) fail(`set on demand, the conversation that had Echo no longer had it: ${kept.result.text.slice(0, 160)} (requests since the setting: ${requestShapes(ctx, fromKept)})`);
    done.push("on demand: the conversation that already had it keeps it, answered");

    // The conversation starts over: deferred, found and loaded by a Glossary search, and then called.
    await startOver();
    const found = await callTurn(ctx, session, "Glossary", { query: "Echo" });
    if (found.result.isError || !found.result.text.includes(`${server}__Echo`)) fail(`on demand, a Glossary search for Echo didn't name it (${found.result.text.slice(0, 200) || "nothing"})`);
    // The one tool that plainly fits, so the search loads it: the bot calls it with no load of its own.
    if (!(/Loaded, callable now: (.*)/.exec(found.result.text)?.[1] ?? "").split(", ").some((t) => t.endsWith(`${server}__Echo`))) fail(`on demand, a Glossary search for Echo found it and didn't load it (${found.result.text.slice(-300)})`);
    from = ctx.requests().length;
    const loaded = await callTurn(ctx, session, "Echo", { text: "loaded" });
    const freshOffer = offeredEcho(ctx, from);
    if (!freshOffer.deferred) fail(`after the conversation started over, the request did not list Echo deferred (${freshOffer.listed ? "listed loaded" : "not listed"})`);
    if (freshOffer.glossary) fail("the search had loaded Echo, and the bot went through Glossary for it once more");
    if (!loaded.result.text.includes(PONG) || loaded.result.isError) fail(`the on-demand call after Glossary loaded it answered ${loaded.result.text.slice(0, 160)}`);
    done.push("on demand, fresh conversation: deferred, found and loaded by a Glossary search, and then answered");

    // Off: at once, whatever the conversation has: not offered, a direct call finds no such tool, the plugin never runs.
    await setTo(server, "off");
    from = ctx.requests().length;
    const off = await ctx.turn(session, `ACCEPTANCE-CALL Echo ${JSON.stringify({ text: "off" })}`, 150_000);
    const said = ctx.requests().slice(from).map((r) => r.toolResult?.text ?? "").join(" ") + JSON.stringify(off.events);
    if (callableEcho(ctx, from)) fail("the tool set to off was still offered to the bot");
    if (!said.includes("ACCEPTANCE-NO-CALL-TOOL Echo")) fail(`with Echo off the turn didn't end as a model finding no such tool (${said.slice(0, 200)})`);
    if (ctx.requests().slice(from).some((r) => r.toolUse?.endsWith("__Echo") === true)) fail("the bot called Echo while it was off");
    const hidden = await callTurn(ctx, session, "Glossary", { query: "Echo" });
    if (hidden.result.text.includes(`${server}__Echo`)) fail(`with Echo off a Glossary search still named it (${hidden.result.text.slice(0, 200)})`);
    const offRow = (await read()).echo;
    if (offRow.permission !== "ask") fail(`turning Echo off changed its permission to ${offRow.permission}`);
    done.push("off: not offered at once, no call possible, its permission still ask");

    // Always on again, in the conversation as it is: offered at once, and called with no Glossary.
    await setTo(server, "always");
    from = ctx.requests().length;
    const always = await callTurn(ctx, session, "Echo", { text: "always" });
    const alwaysOffer = offeredEcho(ctx, from);
    if (!alwaysOffer.listed) fail("always on, Echo was not offered");
    if (alwaysOffer.glossary) fail("always on, the bot still went through Glossary before calling Echo");
    if (!always.result.text.includes(PONG) || always.result.isError) fail(`the always-on call answered ${always.result.text.slice(0, 160)}`);
    done.push("always on: offered loaded and answered with no Glossary");
    return done.join("; ");
  } catch (err) {
    // Which phases had passed when it broke: the kept page and the table name the one that did not.
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.length === 0 ? "nothing" : done.join("; ")})`);
  } finally {
    // Back to on demand, as it is with nothing chosen, whatever happened, so no later row meets a tool left off.
    try {
      const r = await ctx.rpc.request<{ plugins: { pluginId: string; server: string }[] }>("tool.permissions", {});
      const server = r.plugins.find((x) => x.pluginId === PLUGIN)?.server;
      if (server !== undefined) await ctx.rpc.request("tool.setAvailability", { server, tool: "Echo", availability: "on-demand" });
    } catch { /* the plugin is gone with the run */ }
    if (made) {
      const removed = await ctx.rpc.request<{ card?: string }>("plugin.remove", { id: PLUGIN }).catch(() => undefined);
      if (removed?.card !== undefined) await ctx.approveCard(removed.card).catch(() => undefined);
    }
  }
}
