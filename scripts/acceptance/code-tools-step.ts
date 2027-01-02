// A change to the plugins' tools reaches a RUNNING code session (lane AG), headless, on the real path: the user's coding
// session on MOSS's own agent (`moss-code`, started by the app's own method `agent.start`) is running when the fixture
// plugin (acceptance-echo) comes in; its next turn, in the SAME session with no new one started, is offered the plugin's
// `Echo` through the bridge and calls it. Then the user sets `Echo` off in Settings' Tools (`tool.setAvailability`, the
// call the tab makes): the turn after offers no such tool and the plugin never runs; back on, it is offered and runs again.
//
// What the session was told, and when, is read from the scripted model's own requests (the tools each one carried); the
// refusal of a stale name at the call itself, for every way a tool can go away, is the core's tests (agents/tests/
// plugin-reach.test.ts, tool-changes.test.ts). The plugin is put out of the session's reach before it starts (a plugin
// the run already has is switched off and on again; one it hasn't is installed from its folder behind its OK card).
import { BRIDGE_ECHO } from "./fake-anthropic";
import { ensurePlugin, installed } from "./tool-setting-step";
import { callTurn, fail, until, type ExampleCtx } from "./example-steps";

export const CODE_TOOLS_STEP = "a plugin installed while a coding session on MOSS's own agent is running: its next turn, in the same session, is offered the tool and calls it; set off in the user's Tools settings, the turn after is offered none and the plugin never runs; back on, it is called again; and when the model ends the turn after a change without a word, the next one is still answered";

const PLUGIN = "acceptance-echo";
const PONG = "acceptance-echo-pong: acceptance-child-ping";
const ASK = "ACCEPTANCE-CHILD-ECHO: call the echo tool and say what it answered.";

/** An earlier no-Echo reply can still be in the request's history. Require this ask and a normal end.
 *  Count unrelated requests and continuations separately without printing message bodies or engine logs. */
export async function checkEchoAbsent(ctx: Pick<ExampleCtx, "turn" | "requests" | "daemonLog">, session: string, setting: "off" | "on-demand"): Promise<void> {
  const logStart = ctx.daemonLog?.().length ?? 0;
  const from = ctx.requests().length;
  const { events } = await ctx.turn(session, ASK, 150_000);
  const requests = ctx.requests().slice(from);
  const asks = requests.filter((r) => r.toolResult === undefined && r.tools.length > 0 && r.lastUserText.includes(ASK));
  const end = events.find((e) => e.type === "turn_completed");
  const failed = (why: string) => {
    const results = requests.filter((r) => r.toolResult !== undefined).length;
    const reopen = ctx.daemonLog?.().slice(logStart).split("\n").findLast((line) => line.includes(`${session}: moss-code couldn't open its saved session:`));
    const cause = reopen === undefined ? "" : `; saved session failed to reopen${reopen.includes("session/set_config_option got no answer within") ? " (session/set_config_option timed out)" : ""}`;
    fail(`Echo ${setting}: ${why} (${requests.length} requests, ${asks.length} matching asks, ${results} with tool results; turn ${events.find((e) => e.type === "turn_started")?.seq ?? "?"} to ${end?.seq ?? "?"}, stopReason=${end?.stopReason ?? "missing"}${cause})`);
  };
  if (requests.some((r) => r.tools.some((t) => BRIDGE_ECHO.test(t)))) failed("the echo tool was still offered before any load");
  if (requests.some((r) => r.toolUse !== undefined && BRIDGE_ECHO.test(r.toolUse))) failed("the session called the echo tool before any load");
  if (end?.stopReason !== "end_turn") failed("the turn did not finish normally");
  if (!asks.length) failed("the model did not receive the echo request");
  if (setting === "on-demand" && !asks.some((r) => r.tools.includes("Glossary"))) failed("the coding session was not offered Glossary");
}

const messagesOf = (body: unknown): { role?: unknown; content?: unknown }[] => ((body as { messages?: unknown } | undefined)?.messages as { role?: unknown; content?: unknown }[] | undefined) ?? [];
const rolesOf = (body: unknown): string[] => messagesOf(body).map((m) => String(m.role));
/** Whether a request ends with a system message that says something: a change of the tools, beside the person's new message. */
export function endsWithAChange(body: unknown): boolean {
  const messages = messagesOf(body);
  return messages.slice(messages.findLastIndex((m) => m.role === "user") + 1).some((m) => m.role === "system" && (m.content as { length?: number } | undefined)?.length !== undefined && (m.content as { length: number }).length > 0);
}

async function listed(ctx: ExampleCtx): Promise<{ server: string } | undefined> {
  const r = await ctx.rpc.request<{ plugins: { pluginId: string; server: string; tools: { name: string }[] }[] }>("tool.permissions", {});
  return r.plugins.find((x) => x.pluginId === PLUGIN && x.tools.some((t) => t.name === "Echo"));
}

export async function codeToolsStep(ctx: ExampleCtx): Promise<string> {
  const done: string[] = [];
  const already = await installed(ctx);
  let made = false;
  let session: string | undefined;
  try {
    // The plugin is out of the session's reach when it starts.
    if (already) {
      await ctx.rpc.request("plugin.setEnabled", { id: PLUGIN, enabled: false }, 60_000);
      await until("the plugin's tool gone from the Tools list", 30_000, async () => ((await listed(ctx)) === undefined ? true : undefined));
    }
    const computer = (await ctx.rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
    if (computer === undefined) fail("computer.list lists no computer");
    const folder = "code-tools";
    const { mkdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    mkdirSync(join(ctx.userHome, folder), { recursive: true });
    // The user picks the model a coding session of theirs runs: the one the run's key drives, Alpha's.
    const model = (await ctx.rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model;
    if (model === undefined) fail("Alpha has no model to give the user's coding session");

    const seen = () => ctx.requests().length;
    const from0 = seen();
    session = (await ctx.rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/${folder}`, model, prompt: ASK }, 30_000)).session;
    await until("the first turn's end (no echo tool to call)", 120_000, async () => ctx.requests().slice(from0).find((r) => r.lastUserText.includes("ACCEPTANCE-CHILD-ECHO") && r.toolUse === undefined && r.tools.length > 0));
    const first = ctx.requests().slice(from0).filter((r) => r.lastUserText.includes("ACCEPTANCE-CHILD-ECHO"));
    if (first.some((r) => r.tools.some((t) => BRIDGE_ECHO.test(t)))) fail("the echo tool was offered to the session before its plugin was in");
    done.push("the session starts without the plugin's tool");

    // The plugin comes in while the session runs.
    if (already) {
      await ctx.rpc.request("plugin.setEnabled", { id: PLUGIN, enabled: true }, 60_000);
    } else {
      made = await ensurePlugin(ctx);
    }
    await until("the plugin's tool in the Tools list", 60_000, async () => (await listed(ctx)) ?? undefined);
    const server = (await listed(ctx))!.server;
    const from1 = seen();
    const second = await ctx.turn(session, ASK, 150_000);
    const mine1 = ctx.requests().slice(from1);
    const offered = mine1.find((r) => r.tools.some((t) => BRIDGE_ECHO.test(t)));
    if (offered === undefined) fail(`the running session was not offered the echo tool in its next turn (its requests offered ${[...new Set(mine1.flatMap((r) => r.tools.filter((t) => t.startsWith("mcp__moss_"))))].join(", ") || "no bridge tools"}; cards: ${second.cards.join("; ") || "none"}) [packages/core/src/agents/manager.ts refreshBridgeTools]`);
    const called = mine1.find((r) => r.toolUse !== undefined && BRIDGE_ECHO.test(r.toolUse));
    const result = mine1.map((r) => r.toolResult).filter((x): x is { text: string; isError: boolean } => x !== undefined).at(-1);
    if (called === undefined || result === undefined || result.isError || !result.text.includes(PONG)) return fail(`the echo tool was offered but not run to its answer (${called?.toolUse ?? "no call"}: ${(result?.text ?? "no result").slice(0, 200)})`);
    const rows = (await ctx.rpc.request<{ sessions: { id: string }[] }>("session.list", { kinds: ["coding"] })).sessions;
    if (rows.filter((r) => r.id === session).length !== 1) fail("the coding session is not the one that was running");
    done.push(`installed while it ran, the next turn of the same session was offered ${called.toolUse} and got "${PONG}" back`);

    // Set off in Settings' Tools: the next turn is offered no such tool, and the plugin does not run.
    await ctx.rpc.request("tool.setAvailability", { server, tool: "Echo", availability: "off" });
    await checkEchoAbsent(ctx, session, "off");
    done.push("set off, the next turn was offered none and nothing ran");

    // On demand (the owner, 2026-11-18: "Code sessions will also have the glossary"): MOSS's own agent holds the tool back until the
    // session loads it through the bridge's Glossary, which finds it, loads it so the same turn can call it, and the call is
    // judged as an always-on tool's is (the same cards as the call above).
    await ctx.rpc.request("tool.setAvailability", { server, tool: "Echo", availability: "on-demand" });
    await checkEchoAbsent(ctx, session, "on-demand");
    done.push("set on demand, the turn is not offered it, and is offered Glossary");
    const ECHO_NAME = "acceptance-echo-echo__Echo";
    // Called by its exact name with nothing searched and nothing loaded since (turning it off forgot the load of the turns above): it does not run.
    const fullName = called.toolUse!;
    const fromF = seen();
    await ctx.turn(session, `ACCEPTANCE-FORCE ${fullName} ${JSON.stringify({ text: "acceptance-early" })}`, 150_000);
    const mineF = ctx.requests().slice(fromF);
    const earlyAnswer = mineF.map((r) => r.toolResult).filter((x): x is { text: string; isError: boolean } => x !== undefined).at(-1);
    if (earlyAnswer === undefined || earlyAnswer.text.includes(PONG) || !/not been loaded[\s\S]*Glossary/.test(earlyAnswer.text)) fail(`a call to the on-demand echo tool by name before any load ran, or was not answered "not loaded, use Glossary" (${JSON.stringify(earlyAnswer ?? "no result").slice(0, 300)})`);
    done.push(`called by name before a load it was refused ("${earlyAnswer!.text.slice(0, 80)}")`);
    // The load and the call in ONE turn, as a model does: Glossary loads it, and the model's next step (same turn) calls it by name.
    const fromC = seen();
    const called2 = await ctx.turn(session, `ACCEPTANCE-FORCE-LOADED ${fullName} ${ECHO_NAME} ${JSON.stringify({ text: "acceptance-child-ping" })}`, 150_000);
    const mineC = ctx.requests().slice(fromC);
    const callC = mineC.find((r) => r.toolUse === fullName);
    const answerC = mineC.map((r) => r.toolResult).filter((x): x is { text: string; isError: boolean } => x !== undefined).at(-1);
    if (callC === undefined || answerC === undefined || answerC.isError || !answerC.text.includes(PONG)) fail(`the loaded echo tool was not called to its answer (${callC?.toolUse ?? "no call"}: ${(answerC?.text ?? "no result").slice(0, 200)})`);
    if (JSON.stringify(called2.cards) !== JSON.stringify(second.cards)) fail(`the loaded tool's call raised ${JSON.stringify(called2.cards)}, not what the always-on call did (${JSON.stringify(second.cards)})`);
    done.push(`on demand: a load and the call in ONE turn ran the plugin with the cards an always-on call has (the request's tool list ${mineC.some((r) => r.tools.includes(fullName)) ? "showed" : "did not show"} it)`);

    // Off and on demand again, which forgets that load: now a search alone finds it and, as the one tool that plainly fits, loads it. The next
    // turn calls it by its name with no load of its own, and it runs.
    await ctx.rpc.request("tool.setAvailability", { server, tool: "Echo", availability: "off" });
    await checkEchoAbsent(ctx, session, "off");
    await ctx.rpc.request("tool.setAvailability", { server, tool: "Echo", availability: "on-demand" });
    const found = await callTurn(ctx, session, "Glossary", { query: "echo" });
    if (!found.result.text.includes(ECHO_NAME)) fail(`Glossary did not find the on-demand echo tool by ${ECHO_NAME}: ${found.result.text.slice(0, 300)}`);
    if (!(/Loaded, callable now: (.*)/.exec(found.result.text)?.[1] ?? "").split(", ").some((t) => t.endsWith(ECHO_NAME))) fail(`the search that found the echo tool did not load it: ${found.result.text.slice(-300)}`);
    const fromS = seen();
    const called3 = await ctx.turn(session, `ACCEPTANCE-FORCE ${fullName} ${JSON.stringify({ text: "acceptance-child-ping" })}`, 150_000);
    const mineS = ctx.requests().slice(fromS);
    const answerS = mineS.map((r) => r.toolResult).filter((x): x is { text: string; isError: boolean } => x !== undefined).at(-1);
    if (mineS.some((r) => r.toolUse?.endsWith("Glossary") === true) || answerS === undefined || answerS.isError || !answerS.text.includes(PONG)) fail(`after the search the echo tool was not called to its answer (${JSON.stringify(answerS ?? "no result").slice(0, 200)})`);
    if (JSON.stringify(called3.cards) !== JSON.stringify(second.cards)) fail(`the searched tool's call raised ${JSON.stringify(called3.cards)}, not what the always-on call did (${JSON.stringify(second.cards)})`);
    done.push("off and on demand again, a Glossary search alone found and loaded it, and the next turn's call ran");

    // Back on: it runs again. The tool was loaded in this session a moment ago, so the runtime already holds it and does not
    // list it again: the call by its name is the proof (the model's own list is not).
    await ctx.rpc.request("tool.setAvailability", { server, tool: "Echo", availability: "always" });
    const from3 = seen();
    await ctx.turn(session, `ACCEPTANCE-FORCE ${fullName} ${JSON.stringify({ text: "acceptance-child-ping" })}`, 150_000);
    const mine3 = ctx.requests().slice(from3);
    const again = mine3.find((r) => r.toolUse === fullName);
    const answer = mine3.map((r) => r.toolResult).filter((x): x is { text: string; isError: boolean } => x !== undefined).at(-1);
    if (again === undefined || answer === undefined || answer.isError || !answer.text.includes(PONG)) fail(`set back on, the echo tool was not called to its answer (${again?.toolUse ?? "no call"}: ${(answer?.text ?? "no result").slice(0, 200)})`);
    done.push("back on, it ran again");

    // The tools change, the model ends the turn without a word, and the person writes again. The change goes to the model as a system message beside
    // the message it came with; a reply that holds nothing isn't sent back, so it would then stand between two of the person's, which the provider
    // refuses (`requestRefusal`'s placement rule), and with it every later turn of the conversation (the runtime before 0.0.175).
    await ctx.rpc.request("tool.setAvailability", { server, tool: "Echo", availability: "off" });
    const from4 = seen();
    const wordless = await ctx.turn(session, "ACCEPTANCE-WORDLESS", 150_000);
    const told = ctx.requests().slice(from4).find((r) => r.lastUserText.includes("ACCEPTANCE-WORDLESS") && r.tools.length > 0);
    if (!endsWithAChange(told?.body)) fail(`the change of the tools didn't come as a system message with the turn after it, so this proves nothing of it: the request ended with the roles ${rolesOf(told?.body).slice(-4).join(", ") || "of no request"}`);
    if (wordless.events.find((e) => e.type === "turn_completed")?.stopReason !== "end_turn") fail("the turn the model ended without a word did not end normally");
    for (const tag of ["ACCEPTANCE-TAG-AFTERWARDS", "ACCEPTANCE-TAG-ONCEMORE"]) {
      const from = seen();
      const { events } = await ctx.turn(session, tag, 150_000);
      const asked = ctx.requests().slice(from), refused = asked.find((r) => r.refused !== undefined);
      if (refused !== undefined) fail(`after a turn without a word the next request was refused: ${String(refused.refused).slice(0, 200)}`);
      if (events.find((e) => e.type === "turn_completed")?.stopReason !== "end_turn" || !asked.some((r) => r.lastUserText.includes(tag) && r.answered === "text")) fail(`after a turn without a word, ${tag} was not answered`);
    }
    done.push("a change of the tools, a turn without a word, and the two turns after it were answered");
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.length === 0 ? "nothing" : done.join("; ")})`);
  } finally {
    try {
      const l = await listed(ctx);
      if (l !== undefined) await ctx.rpc.request("tool.setAvailability", { server: l.server, tool: "Echo", availability: "on-demand" });
    } catch { /* the plugin is gone with the run */ }
    if (session !== undefined) await ctx.rpc.request("session.stop", { id: session }).catch(() => undefined);
    if (already) {
      await ctx.rpc.request("plugin.setEnabled", { id: PLUGIN, enabled: true }, 60_000).catch(() => undefined);
    } else if (made) {
      const removed = await ctx.rpc.request<{ card?: string }>("plugin.remove", { id: PLUGIN }).catch(() => undefined);
      if (removed?.card !== undefined) await ctx.approveCard(removed.card).catch(() => undefined);
    }
  }
}
