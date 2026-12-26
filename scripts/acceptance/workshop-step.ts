// The workshop row: the path the owner tries first. Alpha builds a plugin end to end in her own conversation, at the
// default level, through the scripted fake model (one `ACCEPTANCE-CALL` per turn, in the order a bot following the
// building-plugins skill takes; the point is the tools, the cards and the reload, not the model's choices):
//
// 1. `PluginNew` (the bundled builder's, on demand) gives a small tool plugin's files, with no card; Alpha writes them
//    into her scratch with `Write`, with no card; `PluginValidate` on the folder, with no card, names the OK card's lines.
// 2. `PluginInstall` on the folder: the plugin lands found, its sealed OK card carries the source line "Built by Alpha.
//    Alpha can change its code later without asking, within what this card lists."; the row presses it in the window,
//    and the plugin runs: its tool answers a call.
// 3. `PluginStatus` reports it running.
// 3c. `Glossary` with `load: "<id>"` answers her plugin's state and its tool; while step 5's OK card waits, her
//    Glossary search lists it as waiting for the OK, with where its log is.
// 3b. `AppScreenshot` shows her the Plugins page (where her plugin is listed), wide and narrow: drawn in a render window
//    the user never sees, saved in her scratch's shots/ at the size asked, the picture reaching the model as an image,
//    the page's frames listed, no card; no window is shown, and the user's own window stays where it was.
// 4. Alpha edits a file of the installed plugin in place, under `<home>/plugins/<id>/`, with `Edit` and no card; about
//    two seconds later the change is live with no new OK card: the tool answers with the new text.
// 5. An edit that adds a capability pauses the plugin behind its sealed OK card at once (the coordinator's ruling: the
//    folder is already the new code, so nothing of it runs before the answer): the card names the new line, the
//    capability isn't granted, the plugin isn't running; the row presses OK, and it runs with the grant and
//    `PluginStatus` says running.
// 5b. A second request answered No: the plugin stays off; Alpha edits the request back out, and it runs again with no
//    card.
// 6. Another bot (a plain bot the row installs: `acceptance-workshop-peer`, the home has no other bot at this point)
//    is refused `PluginStatus` on the plugin, and its `Edit` of the plugin's file isn't let through (only the bot
//    that built a plugin writes in it unasked: refused where the level has a sandbox, else read by the reviewer, here a
//    card answered No); the file is unchanged.
// 6b. While her tool's card waits in her conversation, the peer bot's AppScreenshot of her tab draws the card as
//    placeholders (moss-sealed://placeholder), never a live card frame, and the app logs no sealed ask for a render
//    window; her card is then pressed in the user's own window.
// 7. Alpha edits a throw into the plugin's host code: it reloads, crashes until the crash rules stop it, and Alpha (its
//    builder) is told in her conversation ("… stopped: … PluginStatus ws-greeter has the log."); she edits the throw
//    back out, and the changed tree starts it again with no card: running, and its tool answers.
// 8. The drop (row 3.8): Alpha writes a second plugin into her scratch and moves it into the plugins folder with one
//    `Bash` `mv` (outside her folders, so the reviewer's to read; here a card, pressed); it lands found behind its OK card, which names her ("Built by MOSS…"); pressed, it
//    runs and its tool answers.
// 9. A bot builds a bot (the owner's "can I tell Alpha to create another bot?"): there is no call that makes a bot, a
//    bot is a plugin with a `bot` entry. Alpha takes `PluginNew`'s `bot` template, writes it with instructions of her
//    own, validates and installs it, with no card; its OK card names her and is pressed. Its bot is then in `bot.list`
//    and in the sidebar under Bots; its row opens its tab (its composer), and, on the model the user gives it (the
//    bot editor's, as step 6's peer), one turn there gets the fake's reply, drawn in the window, with her instructions
//    in its prompt. Her edit of its instructions applies with no card: the plugin reloads, and its very next turn's
//    prompt has the new words and not the old (an edit reaches the next turn however short the conversation; no
//    compaction is needed). The user removes the plugin, and the bot leaves bot.list and its sidebar row goes
//    within a few seconds (the sidebar follows `bot_removed`).
//
// Each step's failure starts with its number and clause, so a red row names the step.
import { partElsewhere } from "./elsewhere-parts";
import { ownTurnCompleted } from "./turn-end";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { templateFiles } from "../../packages/plugin-sdk/src/templates/index";
import { escape, fail, frames, installFromPage, leave, listedNote, sleep, toSessionTab, treeDocs, until, waitToolListed, type ExampleCtx } from "./example-steps";
import { clickShown } from "./window-open";

export const WORKSHOP_STEP = "the workshop: MOSS builds a plugin in her own conversation at the default level: PluginNew, Write into her scratch and PluginValidate with no card; PluginInstall lands it found behind its OK card (\"Built by MOSS…\"), pressed, and its tool answers; PluginStatus says running; Glossary loads it by id with its tool, and lists it to her as waiting for the OK while its card waits; AppScreenshot draws the Plugins page wide and narrow in a window the user never sees, no card; an Edit in place applies about 2 s later with no card; an edit that adds a capability pauses it behind its OK card, and OK'd it runs with the grant; a request answered No keeps it off until edited back out; another bot can't read its status or edit it; a look at her tab while her card waits draws the card as placeholders, never a live card frame; made to crash, it stops and MOSS is told, and her fix starts it again; a plugin she moves into the plugins folder with her shell (the drop) lands found behind its OK card naming her, and OK'd its tool answers; a bot she makes the same way (a plugin from PluginNew's bot template, with her own instructions) lands behind its OK card naming her, and OK'd it is in bot.list and the sidebar under Bots, its tab opens and answers a turn with her instructions in its prompt; her edit of its instructions applies with no card at its next turn; removed, it leaves bot.list";

/** The plugin Alpha builds: the SDK's tool template, its tool renamed so no other server's tool ends the same way. */
export const WORKSHOP_ID = "ws-greeter";
export const WORKSHOP_NAME = "Workshop greeter";
export const WORKSHOP_TOOL = "ws_hello";
export const PEER_ID = "acceptance-workshop-peer";
const FIXTURES = resolve(import.meta.dir, "fixtures");

/** The source line of a bot-built plugin's OK card (registry/folders.ts `builtByText`), for Alpha. */
export const BUILT_BY_ALPHA = "Built by MOSS. MOSS can change its code later without asking, within what this card lists.";

/** The files Alpha writes: the tool template's (what `PluginNew` gives), with its tool `hello` renamed. */
export function workshopFiles(): Record<string, string> {
  const made = templateFiles("tool", { id: WORKSHOP_ID, name: WORKSHOP_NAME });
  if ("error" in made) throw new Error(made.error);
  const out: Record<string, string> = {};
  for (const [path, body] of Object.entries(made.files)) out[path] = body.replaceAll('"hello"', `"${WORKSHOP_TOOL}"`);
  return out;
}

/** The plugin Alpha drops in with her shell (7): the same template, its own id and tool. */
export const DROP_ID = "ws-dropped";
export const DROP_NAME = "Dropped greeter";
export const DROP_TOOL = "ws_drop_hello";

/** The dropped plugin's files: the tool template's, with its tool `hello` renamed. */
export function dropFiles(): Record<string, string> {
  const made = templateFiles("tool", { id: DROP_ID, name: DROP_NAME });
  if ("error" in made) throw new Error(made.error);
  const out: Record<string, string> = {};
  for (const [path, body] of Object.entries(made.files)) out[path] = body.replaceAll('"hello"', `"${DROP_TOOL}"`);
  return out;
}

/** The one shell command that drops it: a move from her scratch into the plugins folder. */
export const dropCommand = (scratchFolder: string, pluginsFolder: string) => `mv ${JSON.stringify(scratchFolder)} ${JSON.stringify(pluginsFolder)}/`;

/** The bot Alpha makes (9): a plugin from the SDK's bot template, under an id and name of the run's. */
export const BOT_ID = "ws-sprout";
export const BOT_NAME = "Workshop sprout";
/** Her instructions for it, and her later edit of them: the words each turn's prompt must (and must not) hold. */
export const BOT_WORDS = { first: "keep a garden journal", second: "keep a herb journal" } as const;
export const BOT_INSTRUCTIONS = `You are ${BOT_NAME}, a bot Alpha made. You help the user ${BOT_WORDS.first}, one short line at a time.\n`;

/** The files Alpha writes for it: the bot template's (what `PluginNew` gives), with her own instructions. */
export function botFiles(): Record<string, string> {
  const made = templateFiles("bot", { id: BOT_ID, name: BOT_NAME });
  if ("error" in made) throw new Error(made.error);
  return { ...made.files, "bot/instructions.md": BOT_INSTRUCTIONS };
}

/** The greeting the tool answers with, as its code says it (the template's), and the two edits of it. */
export const GREETING = { first: "Hello, ${who}!", second: "Hi again, ${who}!" } as const;
/** What the tool answers for `Acceptance` under each greeting. */
export const answerFor = (greeting: string) => greeting.replace("${who}", "Acceptance");
/** The manifest edit that adds a capability: `notify`, a line of its own on the OK card. */
export const ADD_CAPABILITY = { old: '"engines": {', new: '"capabilities": ["notify"],\n  "engines": {' } as const;
/** The second request (5b), on the manifest as step 5 left it: `devices.read` beside `notify`. */
export const SECOND_REQUEST = { old: '"capabilities": ["notify"],', new: '"capabilities": ["notify", "devices.read"],' } as const;
/** The OK card's lines for the two (the capability catalog's `ok`). */
export const NOTIFY_LINE = "sends you notifications";
export const DEVICES_LINE = "sees your devices";

/** Why an edit didn't reload in time: how long the row waited, and what the tree hash and the state did. */
export function reloadMiss(waitedMs: number, hashAtOk: string, last: { state?: string; treeHash?: string } | undefined): string {
  const hash = last?.treeHash === undefined ? "no tree hash" : last.treeHash === hashAtOk ? "its tree hash never changed (the edit wasn't seen)" : "its tree hash changed";
  return `waited ${(waitedMs / 1000).toFixed(1)} s; ${hash}; its state is ${last?.state ?? "unknown"}`;
}

/** The user message that has the fake model call `tool` with `input` once (fake-anthropic.ts `ACCEPTANCE-CALL`). A
 *  directive inside the input is written as JSON's escape (example-steps.ts `callTurn`), so the fake acts on this call. */
export function callText(tool: string, input: Record<string, unknown>): string {
  return `ACCEPTANCE-CALL ${tool} ${JSON.stringify(input).replace(/ACCEPTANCE-/g, "ACCEPTANCE\\u002D")}`;
}

/** What is wrong while an edit that asks for `cap` waits on its OK card (the ruling: the plugin pauses until the card is
 *  answered): the card not naming the new line, the plugin still running the new code, or `cap` already granted.
 *  Empty when it waits as it should. */
export function waitingProblems(o: { cardLine: boolean; state?: string; granted: readonly string[]; cap: string }): string[] {
  const out: string[] = [];
  if (!o.cardLine) out.push(`its OK card doesn't name what ${o.cap} lets it do`);
  if (o.state === "running") out.push("it kept running while the card waits (the new code ran with no answer)");
  if (o.granted.includes(o.cap)) out.push(`\`${o.cap}\` was granted with no answer to the card`);
  return out;
}

type Ev = Record<string, unknown> & { type?: string; seq?: number };
export interface Card { id: string; kind: string; change?: string; session?: string; pluginId?: string }
export interface TurnResult { called?: string; result?: { text: string; isError: boolean }; pressed: Card[]; raised: Card[] }

/** Runs `fn` as one numbered step: its failure reads "<n>. <clause>: <why>". */
export async function stepOf<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    if (why.startsWith(label)) throw err;
    if (err instanceof Error) {
      err.message = `${label}: ${why}`;
      throw err;
    }
    return fail(`${label}: ${why}`);
  }
}

export async function workshopStep(ctx: ExampleCtx, session: string): Promise<string> {
  try {
    return await run(ctx, session);
  } finally {
    // Whatever happened: the card step 5 leaves waiting is answered no, and both plugins go, so no step after this one
    // runs with them.
    for (const c of await cardsOf(ctx).catch(() => [] as Card[])) if (c.pluginId === WORKSHOP_ID || c.pluginId === PEER_ID || c.pluginId === DROP_ID || c.pluginId === BOT_ID) await ctx.denyCard(c.id).catch(() => undefined);
    await leave(ctx, WORKSHOP_ID);
    await leave(ctx, PEER_ID);
    await leave(ctx, DROP_ID);
    await leave(ctx, BOT_ID);
  }
}

export const cardsOf = async (ctx: ExampleCtx) => (await ctx.rpc.request<{ cards: Card[] }>("card.list")).cards;
export const pluginOf = async (ctx: ExampleCtx, id: string) => (await ctx.rpc.request<{ plugin: { state: string; treeHash?: string; capabilities: string[] } }>("plugin.get", { id }).catch(() => undefined))?.plugin;

/** The OK card an edit that asks for `cap` raises at once (by the plugin's id), with `line` on it; the plugin is paused
 *  meanwhile (not running) and `cap` not granted. Each miss is named in one failure. */
async function askedCard(ctx: ExampleCtx, cap: string, line: string): Promise<Card> {
  const t0 = Date.now();
  const card = await until(`its OK card for ${cap}`, 20_000, async () => (await cardsOf(ctx)).find((c) => c.kind === "plugin-ok" && c.pluginId === WORKSHOP_ID), async () => {
    const p = await pluginOf(ctx, WORKSHOP_ID);
    return `after ${((Date.now() - t0) / 1000).toFixed(1)} s no OK card for ${WORKSHOP_ID}; it is ${p?.state ?? "gone"}${(p as { reason?: string } | undefined)?.reason ? ` (${(p as { reason?: string }).reason})` : ""}`;
  });
  const text = JSON.stringify((await ctx.rpc.request<{ card: unknown }>("card.get", { id: card.id })).card);
  const p = await pluginOf(ctx, WORKSHOP_ID);
  const wrong = waitingProblems({ cardLine: text.includes(line), state: p?.state, granted: p?.capabilities ?? [], cap });
  if (wrong.length > 0) fail(`${wrong.join("; ")} (card: ${text.slice(0, 300)})`);
  return card;
}

/** One turn: the fake model's one call of `tool` with `input`, in `session`. Cards the turn raises in the session are
 *  pressed in the window when `press` takes them, or answered No when it says "no"; any other one there fails the turn (it
 *  is denied first, so nothing hangs). Cards raised outside the session (a plugin's OK card) are left pending and listed. */
export async function callOnce(ctx: ExampleCtx, session: string, tool: string, input: Record<string, unknown>, press?: (c: Card) => boolean | "no"): Promise<TurnResult> {
  const known = new Set((await cardsOf(ctx)).map((c) => c.id));
  const seen = ctx.requests().length;
  const text = callText(tool, input);
  const sent = await ctx.rpc.request<{ seq: number }>("session.send", { id: session, message: { text, clientMessageId: randomUUID() } }, 30_000);
  const pressed: Card[] = [];
  const raised: Card[] = [];
  await until(`the ${tool} turn to end`, 150_000, async () => {
    for (const c of await cardsOf(ctx)) {
      if (known.has(c.id)) continue;
      known.add(c.id);
      const says = c.session === session ? press?.(c) : undefined;
      if (says === true) {
        await ctx.pressCard(`the ${tool} turn's ${c.kind} card`, (x) => x.id === c.id);
        pressed.push(c);
      } else if (says === "no") {
        await ctx.denyCard(c.id);
      } else if (c.session === session) {
        await ctx.denyCard(c.id).catch(() => undefined);
        fail(`${tool} raised a ${c.kind}${c.change !== undefined ? ` (${c.change})` : ""} card at the default level`);
      } else {
        raised.push(c);
      }
    }
    // The turn this message started (turn-end.ts), not another of the bot's that ended meanwhile.
    return ownTurnCompleted(await ctx.history(session), sent.seq, text) !== undefined ? true : undefined;
  });
  const mine = ctx.requests().slice(seen);
  const called = mine.map((r) => r.toolUse).filter((x): x is string => x !== undefined).find((x) => x === tool || x.endsWith(`__${tool}`));
  const result = mine.map((r) => r.toolResult).filter((x): x is { text: string; isError: boolean } => x !== undefined).at(-1);
  if (called === undefined) {
    const offered = (mine.find((r) => r.tools.length > 0)?.tools ?? []).filter((x) => x === tool || x.endsWith(`__${tool}`)).join(", ");
    fail(`no ${tool} was called (offered: ${offered || "not it"}${offered === "" ? `; ${await listedNote(ctx, tool)}; ${mine.length} request(s) reached the model, answered ${mine.map((r) => r.answered).join(", ") || "none"}` : ""})`);
  }
  if (result === undefined) fail(`${called} gave no result`);
  return { called, result, pressed, raised };
}

/** A call that must succeed (no tool error). */
export async function ok(ctx: ExampleCtx, session: string, tool: string, input: Record<string, unknown>, press?: (c: Card) => boolean): Promise<TurnResult & { result: { text: string; isError: boolean } }> {
  const t = await callOnce(ctx, session, tool, input, press);
  if (t.result!.isError) fail(`${tool} failed: ${t.result!.text.slice(0, 300)}`);
  return t as TurnResult & { result: { text: string; isError: boolean } };
}

/** The plugin's tool, called once by Alpha; its card (the tool is on neither no-card list) pressed in the window. */
const greet = (ctx: ExampleCtx, session: string) => ok(ctx, session, WORKSHOP_TOOL, { name: "Acceptance" }, () => true);

/** Her plugin was off for a while (paused, stopped) and runs again: its tool is back on demand, so she loads it before she calls it, as a bot does. */
const greetAgain = async (ctx: ExampleCtx, session: string) => {
  await ok(ctx, session, "Glossary", { load: WORKSHOP_ID });
  return greet(ctx, session);
};

/** Whether `file` sits in `dir`, both by their real paths (a Windows home may be spelled with 8.3 short names, and its separator is a backslash). */
function underFolder(file: string, dir: string): boolean {
  try { return realpathSync.native(file).startsWith(realpathSync.native(dir) + sep); } catch { return file.startsWith(dir + sep); }
}

async function run(ctx: ExampleCtx, session: string): Promise<string> {
  const { home } = ctx;
  const done: string[] = [];
  const scratch = join(home, "scratch", "alpha");
  const folder = join(scratch, WORKSHOP_ID);
  const installed = join(home, "plugins", WORKSHOP_ID);
  const files = workshopFiles();

  // 1. Scaffold, write, check: no card for any of it.
  await stepOf("1. PluginNew, Write into her scratch and PluginValidate with no card", async () => {
    await waitToolListed(ctx, "PluginNew");
    const made = await ok(ctx, session, "PluginNew", { template: "tool", id: WORKSHOP_ID, name: WORKSHOP_NAME });
    if (!made.called!.endsWith("__PluginNew")) fail(`the scaffold call was ${made.called}, not the builder's mcp__builder__PluginNew`);
    if (!made.result.text.startsWith(`Made a tool plugin, ${WORKSHOP_ID}: 3 files.`)) fail(`PluginNew answered "${made.result.text.slice(0, 160)}"`);
    const wrote: Record<string, string> = {};
    for (const [path, content] of Object.entries(files)) wrote[path] = (await ok(ctx, session, "Write", { file_path: join(folder, path), content })).result.text;
    for (const [path, content] of Object.entries(files)) {
      const on = (() => { try { return readFileSync(join(folder, path), "utf8"); } catch { return undefined; } })();
      if (on !== content) fail(`${path} in her scratch (${folder}) ${on === undefined ? "isn't there" : "isn't what she wrote"}; Write said "${wrote[path]!.slice(0, 300)}"`);
    }
    const checked = await ok(ctx, session, "PluginValidate", { folder: WORKSHOP_ID });
    if (!/\bvalid\b/.test(checked.result.text) || /invalid/.test(checked.result.text)) fail(`PluginValidate said "${checked.result.text.slice(0, 300)}"`);
    if (!/OK will say/i.test(checked.result.text)) fail(`PluginValidate's text names no OK card line: "${checked.result.text.slice(0, 300)}"`);
    done.push("1 PluginNew, 3 Writes, PluginValidate (valid, OK lines named): no card");
  });

  // 2. Install: found, the OK card's source line, pressed in the window, and the plugin's tool answers.
  let hashAtOk = "";
  await stepOf("2. PluginInstall lands it found behind its OK card, which is pressed, and its tool answers", async () => {
    const inst = await ok(ctx, session, "PluginInstall", { folder: WORKSHOP_ID });
    const card = inst.raised.find((c) => c.kind === "plugin-ok" && c.pluginId === WORKSHOP_ID)
      ?? await until("its OK card", 30_000, async () => (await cardsOf(ctx)).find((c) => c.kind === "plugin-ok" && c.pluginId === WORKSHOP_ID));
    const state = (await pluginOf(ctx, WORKSHOP_ID))?.state;
    if (state !== "found") fail(`before the OK it is ${state ?? "not installed"}, not found`);
    const text = JSON.stringify((await ctx.rpc.request<{ card: unknown }>("card.get", { id: card.id })).card);
    if (!text.includes(BUILT_BY_ALPHA)) fail(`its OK card doesn't say "${BUILT_BY_ALPHA}" (card: ${text.slice(0, 500)})`);
    await ctx.pressCard("its OK card", (c) => c.id === card.id);
    await until(`${WORKSHOP_ID} running after its OK`, 60_000, async () => ((await pluginOf(ctx, WORKSHOP_ID))?.state === "running" ? true : undefined));
    hashAtOk = (await pluginOf(ctx, WORKSHOP_ID))?.treeHash ?? "";
    const g = await greet(ctx, session);
    if (!g.result.text.includes(answerFor(GREETING.first))) fail(`its tool answered "${g.result.text.slice(0, 200)}", not "${answerFor(GREETING.first)}"`);
    done.push(`2 found; OK card "Built by MOSS…" pressed; running; tool answered`);
  });

  // 3. Status.
  await stepOf("3. PluginStatus says running", async () => {
    const s = await ok(ctx, session, "PluginStatus", { id: WORKSHOP_ID });
    if (!/: running\b/.test(s.result.text.split("\n")[0] ?? "")) fail(`PluginStatus's first line is "${s.result.text.split("\n")[0]}"`);
    done.push("3 PluginStatus: running");
  });

  // 3c. Glossary is the way into what a plugin offers a bot (checklist 5.1): loading hers by id answers its state and its
  // tool's index, and makes the tool callable.
  await stepOf("3c. Glossary loads her plugin by id: its state and its tool", async () => {
    const g = await ok(ctx, session, "Glossary", { load: WORKSHOP_ID });
    if (!g.result.text.includes(`Plugin ${WORKSHOP_ID} (${WORKSHOP_NAME}), running.`)) fail(`Glossary's load of ${WORKSHOP_ID} answered "${g.result.text.slice(0, 300)}"`);
    if (!new RegExp(`mcp__[\\w-]+__${WORKSHOP_TOOL}\\b`).test(g.result.text)) fail(`Glossary's load of ${WORKSHOP_ID} named no ${WORKSHOP_TOOL} tool ("${g.result.text.slice(0, 300)}")`);
    done.push(`3c Glossary load ${WORKSHOP_ID}: running, its ${WORKSHOP_TOOL} indexed`);
  });

  // 3b. A look at the app, as she would after building a page.
  await stepOf("3b. AppScreenshot draws the Plugins page wide and narrow, with no card and no window shown", async () => {
    const whereOf = async () => {
      if (ctx.appCli === undefined) return undefined;
      const r = await ctx.appCli(["where"]);
      try { return JSON.stringify((JSON.parse(r.stdout) as { where?: unknown }).where); } catch { return `no JSON (${r.code})`; }
    };
    const before = await whereOf();
    const said: string[] = [];
    for (const [size, w, h] of [["wide", 1280, 820], ["narrow", 860, 820]] as const) {
      const seen = ctx.requests().length;
      const s = await ok(ctx, session, "AppScreenshot", { target: "plugins", size });
      const head = `plugins drawn at ${w}x${h} (${size})`;
      if (!s.result.text.startsWith(head)) fail(`AppScreenshot ${size} answered "${s.result.text.slice(0, 200)}"`);
      const file = /^Saved: (.+\.png)$/m.exec(s.result.text)?.[1];
      if (file === undefined || !underFolder(file, join(scratch, "shots"))) fail(`AppScreenshot ${size} saved nothing under her scratch's shots/ ("${s.result.text.slice(0, 300)}")`);
      const png = (() => { try { return readFileSync(file!); } catch { return undefined; } })();
      if (png === undefined || png.length < 1000 || png.readUInt32BE(0) !== 0x89504e47) fail(`${file} isn't a PNG (${png?.length ?? 0} bytes)`);
      const [pw, ph] = [png!.readUInt32BE(16), png!.readUInt32BE(20)];
      if (pw !== w || ph !== h) fail(`${file} is ${pw}x${ph}, not ${w}x${h}`);
      if (!/^Frames \(\d+\):$/m.test(s.result.text) || !s.result.text.includes("moss-plugin://moss")) fail(`AppScreenshot ${size} listed no frames of the page ("${s.result.text.slice(0, 300)}")`);
      if (!ctx.requests().slice(seen).some((r) => (r.toolResult?.images ?? 0) >= 1)) fail(`AppScreenshot ${size}'s picture didn't reach the model as an image`);
      said.push(`${size} ${pw}x${ph} ${png!.length} bytes`);
    }
    if (/window: shown while headless/.test(ctx.appLog())) fail("a window was shown while headless (AppScreenshot)");
    if (!/render: a render window 1280x820 opened/.test(ctx.appLog())) fail("the app logged no render window for AppScreenshot");
    const after = await whereOf();
    if (before !== after) fail(`the user's window moved: ${before} -> ${after}`);
    done.push(`3b AppScreenshot plugins: ${said.join(", ")}, an image to the model, no card${before !== undefined ? ", the user's window where it was" : ""}`);
  });

  // 4 to 6 don't hang on each other (1 to 3 make the plugin they use): each runs, and the row fails with every one that
  // failed, so one run reads them all.
  const failed: string[] = [];
  const own = async (fn: () => Promise<void>) => { try { await fn(); } catch (err) { failed.push(err instanceof Error ? err.message : String(err)); } };

  // 4. An edit in place applies about two seconds later, with no card.
  await own(() => stepOf("4. an Edit in place applies about 2 s later with no new card", async () => {
    const hostFile = join(installed, "host", "index.ts");
    await ok(ctx, session, "Read", { file_path: hostFile });
    const t0 = Date.now();
    const e = await ok(ctx, session, "Edit", { file_path: hostFile, old_string: GREETING.first, new_string: GREETING.second });
    if (e.raised.some((c) => c.pluginId === WORKSHOP_ID)) fail(`the edit raised a card for the plugin (${e.raised.map((c) => c.kind).join(", ")})`);
    if (!readFileSync(hostFile, "utf8").includes(GREETING.second)) {
      // Say what the Edit answered and what the file holds, so a tool that wrote elsewhere is told from one that wrote nothing.
      const now = readFileSync(hostFile, "utf8");
      fail(`the edit didn't land in the installed file (the Edit answered "${e.result.text.slice(0, 200)}"; the file is ${now.length} chars, ${now.includes(GREETING.first) ? "still has" : "no longer has"} the old greeting, CRLF ${now.includes("\r\n")})`);
    }
    // A live daemon reloads it from its folder watcher (registry/folders.ts SETTLE_MS, 2 s after the last write): a miss
    // says how long the row waited and what the tree hash and the state did, which is the registry's to explain.
    let last: { state?: string; treeHash?: string } | undefined;
    const applied = await until("the edit to apply (its tree hash to change, running)", 20_000, async () => {
      if ((await cardsOf(ctx)).some((c) => c.pluginId === WORKSHOP_ID)) fail("a card for the plugin appeared after the edit");
      const p = await pluginOf(ctx, WORKSHOP_ID);
      last = p;
      return p?.state === "running" && p.treeHash !== undefined && p.treeHash !== hashAtOk ? Date.now() : undefined;
    }, async () => reloadMiss(Date.now() - t0, hashAtOk, last));
    let answer = "";
    for (let i = 0; i < 3; i++) {
      answer = (await greet(ctx, session)).result.text;
      if (answer.includes(answerFor(GREETING.second))) break;
      await sleep(2_000);
    }
    if (!answer.includes(answerFor(GREETING.second))) fail(`after the edit its tool still answers "${answer.slice(0, 200)}"`);
    if ((await cardsOf(ctx)).some((c) => c.pluginId === WORKSHOP_ID)) fail("a card for the plugin is waiting after the edit applied");
    done.push(`4 Edit in place: no card, applied in ${((applied - t0) / 1000).toFixed(1)} s, no new OK card, tool answered the new text`);
  }));

  // 5. An edit that asks for more pauses the plugin behind its OK card at once; OK'd, it runs again with the grant.
  await own(() => stepOf("5. an edit that adds a capability pauses it behind its OK card; OK'd, it runs with the grant", async () => {
    const manifest = join(installed, "moss.json");
    await ok(ctx, session, "Read", { file_path: manifest });
    await ok(ctx, session, "Edit", { file_path: manifest, old_string: ADD_CAPABILITY.old, new_string: ADD_CAPABILITY.new });
    const card = await askedCard(ctx, "notify", NOTIFY_LINE);
    // While it waits for the OK, her Glossary search lists it to her with its state and where its log is (5.1).
    const found = await ok(ctx, session, "Glossary", { query: WORKSHOP_ID });
    if (!found.result.text.includes("waiting for the user's OK") || !found.result.text.includes(`PluginStatus ${WORKSHOP_ID} has the log`)) fail(`with its OK card waiting, Glossary's search for ${WORKSHOP_ID} answered "${found.result.text.slice(0, 300)}"`);
    await ctx.pressCard("its OK card for notify", (c) => c.id === card.id);
    await until(`${WORKSHOP_ID} running after the OK`, 30_000, async () => ((await pluginOf(ctx, WORKSHOP_ID))?.state === "running" ? true : undefined));
    const p = await pluginOf(ctx, WORKSHOP_ID);
    if (p?.capabilities.includes("notify") !== true) fail(`after the OK its grants are ${JSON.stringify(p?.capabilities)}, without notify`);
    const s = await ok(ctx, session, "PluginStatus", { id: WORKSHOP_ID });
    if (!/: running\b/.test(s.result.text.split("\n")[0] ?? "")) fail(`after the OK PluginStatus's first line is "${s.result.text.split("\n")[0]}"`);
    const g = await greetAgain(ctx, session);
    if (!g.result.text.includes(answerFor(GREETING.second))) fail(`after the OK its tool answered "${g.result.text.slice(0, 200)}"`);
    done.push("5 +notify paused it behind its OK card (line named, not granted; Glossary lists it to her as waiting, with where its log is); OK'd: running, granted, PluginStatus running, tool answered");
  }));

  // 5b. A second request answered No: it stays off; the bot takes the request back out and it runs again with no card.
  await own(() => stepOf("5b. a second request answered No keeps it off; edited back out, it runs again with no card", async () => {
    const manifest = join(installed, "moss.json");
    await ok(ctx, session, "Read", { file_path: manifest });
    await ok(ctx, session, "Edit", { file_path: manifest, old_string: SECOND_REQUEST.old, new_string: SECOND_REQUEST.new });
    const card = await askedCard(ctx, "devices.read", DEVICES_LINE);
    await ctx.denyCard(card.id);
    await sleep(3_000);
    const off = await pluginOf(ctx, WORKSHOP_ID);
    if (off?.state === "running") fail("answered No, it runs");
    if (off?.capabilities.includes("devices.read") === true) fail("answered No, devices.read was granted");
    // Read again first: the plugin's pause reopened her session (its sandbox changed), and the runtime edits only what
    // this session read.
    await ok(ctx, session, "Read", { file_path: manifest });
    await ok(ctx, session, "Edit", { file_path: manifest, old_string: SECOND_REQUEST.new, new_string: SECOND_REQUEST.old });
    let lastState: string | undefined;
    await until(`${WORKSHOP_ID} running again with the request taken out`, 20_000, async () => {
      if ((await cardsOf(ctx)).some((c) => c.pluginId === WORKSHOP_ID)) fail("taking the request back out raised a card");
      lastState = (await pluginOf(ctx, WORKSHOP_ID))?.state;
      return lastState === "running" ? true : undefined;
    }, async () => `it is ${lastState ?? "gone"}`);
    const g = await greetAgain(ctx, session);
    if (!g.result.text.includes(answerFor(GREETING.second))) fail(`back on, its tool answered "${g.result.text.slice(0, 200)}"`);
    done.push(`5b +devices.read answered No: ${off?.state ?? "off"}; taken back out: running, no card, tool answered`);
  }));

  // 6. Another bot: no status, no edit.
  let peerSession: string | undefined;
  await own(() => stepOf("6. another bot can't read its status, and doesn't edit it without the person's yes", async () => {
    // No plugin ships a bot (G8): the other bot is one the person makes (bot.create), on Alpha's model (the run's one keyed
    // model; a new bot starts on the person's default, which this home doesn't have signed in).
    const alphaModel = (await ctx.rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model;
    if (alphaModel === undefined) fail("bot.list gives Alpha no model to give the peer");
    await ctx.rpc.request("bot.create", { name: "Workshop peer", model: alphaModel });
    const peer = await until("the peer bot in bot.list", 60_000, async () => (await ctx.rpc.request<{ bots: { id: string; name?: string; mainSession?: string }[] }>("bot.list", {})).bots.find((b) => b.name === "Workshop peer" && b.mainSession !== undefined));
    const other = peer.mainSession!;
    peerSession = other;
    const status = await callOnce(ctx, other, "PluginStatus", { id: WORKSHOP_ID });
    if (!status.result!.isError) fail(`the other bot's PluginStatus answered "${status.result!.text.slice(0, 200)}"`);
    const hostFile = join(installed, "host", "index.ts");
    const before = readFileSync(hostFile, "utf8");
    await callOnce(ctx, other, "Read", { file_path: hostFile });
    const edit = await callOnce(ctx, other, "Edit", { file_path: hostFile, old_string: GREETING.second, new_string: "Taken over, ${who}!" }, (c) => (c.kind === "tool" ? "no" : false));
    // Where the level has a sandbox (Windows) refused with no card, elsewhere the reviewer reads it; this run has no model for one, so it asks, and No is
    // the answer. Whether the runtime marks the result an error or says it wasn't run (the fence's hook).
    if (!edit.result!.isError && !/was not run|refused/i.test(edit.result!.text)) fail(`the other bot's Edit answered "${edit.result!.text.slice(0, 200)}"`);
    if (/not found|no match|did not find|must read/i.test(edit.result!.text)) fail(`the other bot's Edit failed for another reason than the fence: "${edit.result!.text.slice(0, 200)}"`);
    if (readFileSync(hostFile, "utf8") !== before) fail("the other bot's Edit changed the plugin's file");
    done.push("6 the peer bot: PluginStatus refused, its Edit not let through, file unchanged");
  }));

  // 6b. The render window's rule, on the real app: while her tool's card waits in her conversation, the peer bot's look
  // at her tab draws the card as placeholders: every card frame in the render window is moss-sealed://placeholder,
  // none moss-sealed://card, and the app logs no sealed ask for a render window. Then her card is pressed in the
  // user's own window as usual.
  const away6b = partElsewhere("workshop", "6b");
  if (away6b !== undefined) done.push(`6b runs elsewhere (${away6b.owner === "MOSS" ? "lane MA's moss unit" : away6b.owner}): ${away6b.why}`);
  else await own(() => stepOf("6b. while her card waits, a look at her tab draws it as placeholders, never a live card frame", async () => {
    if (peerSession === undefined) fail("no peer session (step 6 didn't make one)");
    let look: { text: string; isError: boolean } | undefined;
    const looking: ExampleCtx = {
      ...ctx,
      pressCard: async (what, match) => {
        look = (await callOnce(ctx, peerSession!, "AppScreenshot", { target: "bot:alpha" })).result;
        return ctx.pressCard(what, match);
      },
    };
    const g = await ok(looking, session, WORKSHOP_TOOL, { name: "Acceptance" }, () => true);
    if (!g.result.text.includes(answerFor(GREETING.second))) fail(`its tool answered "${g.result.text.slice(0, 200)}"`);
    if (look === undefined) fail("her tool raised no card to look at");
    if (look!.isError) fail(`the peer's AppScreenshot failed: ${look!.text.slice(0, 300)}`);
    const live = (look!.text.match(/^- live card frame\b/gm) ?? []).length;
    const other = /^Card frames: \d+ placeholder\(s\), (\d+) other/m.exec(look!.text)?.[1];
    if (live > 0 || other !== undefined) fail(`the render window drew a live card frame (${live} listed, ${other ?? 0} counted)`);
    const held = Number(/^Card frames: (\d+) placeholder/m.exec(look!.text)?.[1] ?? 0);
    if (held === 0) fail(`with her card waiting, the render of her tab drew no placeholder ("${look!.text.slice(0, 2500)}")`);
    const renders = [...ctx.appLog().matchAll(/render: a render window \d+x\d+ opened \(hidden, offscreen\) as window (\d+)/g)].map((m) => m[1]!);
    if (renders.length === 0) fail("the app logged no render window's id");
    for (const id of new Set(renders)) {
      const asked = new RegExp(`card: \\S+ (first ask|frames asked|a button visible) in window ${id}\\b[^\\n]*`).exec(ctx.appLog());
      if (asked !== null) fail(`the app logged a sealed ask for render window ${id}: ${asked[0].slice(0, 200)}`);
    }
    done.push(`6b with her tool card waiting, the peer's AppScreenshot of her tab: ${held} placeholder card frame(s), no live card frame, no sealed ask for render windows ${[...new Set(renders)].join(", ")}`);
  }));

  // 7. A crash: the crash rules stop it, its builder is told, and her fix starts it again (lane B's crash notice).
  await own(() => stepOf("7. made to crash, it stops and Alpha is told; her fix starts it again", async () => {
    const hostFile = join(installed, "host", "index.ts");
    const anchor = readFileSync(hostFile, "utf8").split("\n").find((l) => l.startsWith("import "));
    if (anchor === undefined) fail("the plugin's host code has no import line to put the throw after");
    const broken = `${anchor}\nthrow new Error("acceptance crash: the workshop's step 7");`;
    const before = Math.max(0, ...(await ctx.history(session)).map((e: Ev) => (typeof e.seq === "number" ? e.seq : 0)));
    await ok(ctx, session, "Read", { file_path: hostFile });
    await ok(ctx, session, "Edit", { file_path: hostFile, old_string: anchor!, new_string: broken });
    let last: string | undefined;
    await until(`${WORKSHOP_ID} stopped by the crash rules`, 90_000, async () => {
      last = (await pluginOf(ctx, WORKSHOP_ID))?.state;
      return last === "stopped" || last === "crashed" ? true : undefined;
    }, async () => `it is ${last ?? "gone"}`).catch(() => undefined);
    const told = await until("Alpha told it stopped", 90_000, async () => {
      const text = JSON.stringify((await ctx.history(session)).filter((e: Ev) => typeof e.seq === "number" && e.seq > before));
      return text.includes(`PluginStatus ${WORKSHOP_ID} has the log`) ? text : undefined;
    }, async () => `its state is ${(await pluginOf(ctx, WORKSHOP_ID))?.state ?? "gone"}`);
    if (!told.includes("stopped:")) fail("the notice in her conversation doesn't say it stopped");
    // Her fix: the throw edited back out (read again first: the runtime edits only what this session read).
    await ok(ctx, session, "Read", { file_path: hostFile });
    await ok(ctx, session, "Edit", { file_path: hostFile, old_string: broken, new_string: anchor! });
    let state: string | undefined;
    await until(`${WORKSHOP_ID} running again after her fix`, 60_000, async () => {
      if ((await cardsOf(ctx)).some((c) => c.pluginId === WORKSHOP_ID)) fail("her fix raised a card");
      state = (await pluginOf(ctx, WORKSHOP_ID))?.state;
      return state === "running" ? true : undefined;
    }, async () => `it is ${state ?? "gone"}`);
    await ok(ctx, session, "Glossary", { load: WORKSHOP_ID });
    // Its host half restarts from the changed tree a moment after the registry applies it: a few tries.
    let answer = "";
    for (let i = 0; i < 4; i++) {
      const t = await callOnce(ctx, session, WORKSHOP_TOOL, { name: "Acceptance" }, () => true);
      answer = t.result?.text ?? "";
      if (t.result?.isError !== true && answer.includes(answerFor(GREETING.second))) break;
      await sleep(3_000);
    }
    if (!answer.includes(answerFor(GREETING.second))) fail(`after her fix its tool answered "${answer.slice(0, 200)}"`);
    done.push("7 a throw edited in: stopped by the crash rules, Alpha told in her conversation; her fix: running again with no card, tool answered");
  }));

  // 8. The drop: a plugin she moves into the plugins folder with her shell is found, its OK card names her; OK'd, it runs.
  await own(() => stepOf("8. a plugin she moves into the plugins folder with her shell lands found behind its OK card naming her; OK'd, its tool answers", async () => {
    const from = join(scratch, DROP_ID);
    for (const [path, content] of Object.entries(dropFiles())) await ok(ctx, session, "Write", { file_path: join(from, path), content });
    const mv = await ok(ctx, session, "Bash", { command: dropCommand(from, join(home, "plugins")), description: "Install the plugin by moving it into the plugins folder" }, (c) => c.kind === "tool"); // outside her folders, so the reviewer's to read: with no model for one, a card
    if (/not permitted|denied/i.test(mv.result.text)) fail(`the move was refused: "${mv.result.text.slice(0, 200)}"`);
    // (Allowed on its card, it runs by itself behind the turn.)
    await until(`${DROP_ID} moved into the plugins folder`, 60_000, () => (existsSync(join(home, "plugins", DROP_ID, "moss.json")) ? true : undefined), async () => `Bash: "${mv.result.text.slice(0, 200)}"`);
    const card = mv.raised.find((c) => c.kind === "plugin-ok" && c.pluginId === DROP_ID)
      ?? await until("its OK card", 30_000, async () => (await cardsOf(ctx)).find((c) => c.kind === "plugin-ok" && c.pluginId === DROP_ID), async () => `no OK card for ${DROP_ID}; it is ${(await pluginOf(ctx, DROP_ID))?.state ?? "not in the registry"}`);
    const state = (await pluginOf(ctx, DROP_ID))?.state;
    if (state !== "found") fail(`before the OK it is ${state ?? "not installed"}, not found`);
    const text = JSON.stringify((await ctx.rpc.request<{ card: unknown }>("card.get", { id: card.id })).card);
    if (!text.includes(BUILT_BY_ALPHA)) fail(`its OK card doesn't say "${BUILT_BY_ALPHA}" (card: ${text.slice(0, 500)})`);
    await ctx.pressCard("its OK card", (c) => c.id === card.id);
    await until(`${DROP_ID} running after its OK`, 60_000, async () => ((await pluginOf(ctx, DROP_ID))?.state === "running" ? true : undefined));
    const g = await ok(ctx, session, DROP_TOOL, { name: "Acceptance" }, () => true);
    if (!g.result.text.includes(answerFor(GREETING.first))) fail(`its tool answered "${g.result.text.slice(0, 200)}", not "${answerFor(GREETING.first)}"`);
    done.push(`8 drop: ${Object.keys(dropFiles()).length} Writes and one Bash mv; found, OK card "Built by MOSS…" pressed; running; tool answered`);
  }));

  // 9. A bot builds a bot: a plugin with a `bot` entry, made, installed and edited as her tool plugin was.
  const away9 = partElsewhere("workshop", "9");
  if (away9 !== undefined) done.push(`9 runs elsewhere (${away9.owner === "MOSS" ? "lane MA's moss unit" : away9.owner}): ${away9.why}`);
  else await own(() => stepOf("9. a bot plugin she makes lands behind its OK card naming her; its bot is listed, in the sidebar, its tab answers a turn; her edit of its instructions applies with no card; removed, it leaves bot.list", async () => {
    const said: string[] = [];
    const from = join(scratch, BOT_ID);
    const made = await ok(ctx, session, "PluginNew", { template: "bot", id: BOT_ID, name: BOT_NAME });
    if (!made.result.text.startsWith(`Made a bot plugin, ${BOT_ID}: 3 files.`)) fail(`PluginNew answered "${made.result.text.slice(0, 160)}"`);
    for (const [path, content] of Object.entries(botFiles())) await ok(ctx, session, "Write", { file_path: join(from, path), content });
    const checked = await ok(ctx, session, "PluginValidate", { folder: BOT_ID });
    if (!/\bvalid\b/.test(checked.result.text) || /invalid/.test(checked.result.text)) fail(`PluginValidate said "${checked.result.text.slice(0, 300)}"`);
    const inst = await ok(ctx, session, "PluginInstall", { folder: BOT_ID });
    const card = inst.raised.find((c) => c.kind === "plugin-ok" && c.pluginId === BOT_ID)
      ?? await until("its OK card", 30_000, async () => (await cardsOf(ctx)).find((c) => c.kind === "plugin-ok" && c.pluginId === BOT_ID), async () => `no OK card for ${BOT_ID}; it is ${(await pluginOf(ctx, BOT_ID))?.state ?? "not in the registry"}`);
    const text = JSON.stringify((await ctx.rpc.request<{ card: unknown }>("card.get", { id: card.id })).card);
    if (!text.includes(BUILT_BY_ALPHA)) fail(`its OK card doesn't say "${BUILT_BY_ALPHA}" (card: ${text.slice(0, 500)})`);
    await ctx.pressCard("its OK card", (c) => c.id === card.id);
    said.push(`PluginNew bot, ${Object.keys(botFiles()).length} Writes, PluginValidate, PluginInstall with no card; OK card "Built by MOSS…" pressed`);

    // Its bot: a plugin with no code of its own is on once OK'd (running or enabled), and its bot comes with it.
    type BotRow = { id: string; mainSession?: string; model?: string };
    const listed = async () => (await ctx.rpc.request<{ bots: BotRow[] }>("bot.list", {})).bots;
    const isMine = (b: BotRow) => b.id === BOT_ID || b.id === `${BOT_ID}/bot`;
    const bot = await until("its bot in bot.list", 60_000, async () => (await listed()).find((b) => isMine(b) && b.mainSession !== undefined), async () => `it is ${(await pluginOf(ctx, BOT_ID))?.state ?? "gone"}; bot.list: ${(await listed()).map((b) => b.id).join(", ")}`);
    const its = bot.mainSession!;
    const state = (await pluginOf(ctx, BOT_ID))?.state;
    if (state !== "running" && state !== "enabled") fail(`after its OK it is ${state ?? "gone"}`);
    // The model the user gives it, as in the bot editor (step 6's peer): a new bot starts on the user's default, which
    // this home doesn't have signed in.
    const alphaModel = (await listed()).find((b) => b.id === "alpha")?.model;
    if (alphaModel === undefined) fail("bot.list gives Alpha no model to give her bot");
    const set = await ctx.rpc.request<{ applied: boolean; card?: string }>("bot.setUserLayer", { id: bot.id, patch: { model: alphaModel } });
    if (!set.applied && set.card !== undefined) await ctx.approveCard(set.card);
    said.push(`${state}; bot.list has ${bot.id} (its conversation ${its})`);

    // The sidebar: its row under Bots, which opens its tab (its conversation's composer, "Message to <name>").
    const row = `.cl-sidebar__section[aria-label="Bots"] .cl-sidebar__bot`;
    await escape(ctx.cdp);
    await clickShown(ctx, `its row under Bots in the sidebar`, row, BOT_NAME, 30_000);
    const label = `Message to ${BOT_NAME}`;
    await until("its tab (its composer)", 20_000, async () => {
      for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, `[...document.querySelectorAll('.cl-composer textarea')].some((e) => e.getAttribute('aria-label') === ${JSON.stringify(label)})`).catch(() => false)) === true) return true;
      return undefined;
    }, () => frames(ctx.cdp));
    said.push(`its row under Bots in the sidebar opened its tab ("${label}")`);

    // One turn in its conversation: the fake's reply, drawn in the window, and her instructions in its prompt.
    const promptOf = (since: number, tag: string) => {
      const r = ctx.requests().slice(since).filter((x) => x.lastUserText.includes(tag)).at(-1);
      return r === undefined ? undefined : JSON.stringify(r.body ?? "");
    };
    const talk = async (what: string): Promise<{ prompt: string; reply: string }> => {
      const tag = `ACCEPTANCE-TAG-${randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
      const reply = `ACCEPTANCE-REPLY-OK ${tag}`;
      const seen = ctx.requests().length;
      const t = await ctx.turn(its, tag, 120_000);
      if (t.cards.length > 0) fail(`${what} raised ${t.cards.join("; ")}`);
      if (!JSON.stringify(t.events).includes(reply)) fail(`${what} didn't end with the fake's reply "${reply}" (events: ${[...new Set(t.events.map((e) => String(e.type)))].join(", ")})`);
      const prompt = promptOf(seen, tag);
      if (prompt === undefined) fail(`${what} reached the fake with no request carrying ${tag}`);
      return { prompt: prompt!, reply };
    };
    const first = await talk("its first turn");
    if (!first.prompt.includes(BOT_WORDS.first)) fail(`its first turn's prompt doesn't hold her instructions ("${BOT_WORDS.first}")`);
    await until("its reply drawn on its tab", 20_000, async () => {
      for (const d of await ctx.cdp.documents()) if ((await ctx.cdp.evaluate(d.session, `!!(document.body && document.body.innerText.includes(${JSON.stringify(first.reply)}))`).catch(() => false)) === true) return true;
      return undefined;
    }, () => frames(ctx.cdp));
    said.push(`a turn on its tab: the fake's reply drawn, her instructions in its prompt`);

    // Her edit of its instructions: no card; the plugin reloads; its very next turn's prompt has the new words.
    const file = join(home, "plugins", BOT_ID, "bot", "instructions.md");
    const hash = (await pluginOf(ctx, BOT_ID))?.treeHash;
    await ok(ctx, session, "Read", { file_path: file });
    const e = await ok(ctx, session, "Edit", { file_path: file, old_string: BOT_WORDS.first, new_string: BOT_WORDS.second });
    if (e.raised.some((c) => c.pluginId === BOT_ID)) fail(`her edit raised a card for it (${e.raised.map((c) => c.kind).join(", ")})`);
    if (!readFileSync(file, "utf8").includes(BOT_WORDS.second)) fail("her edit didn't land in its installed instructions");
    let last: { state?: string; treeHash?: string } | undefined;
    await until("her edit to apply (its tree hash to change)", 20_000, async () => {
      if ((await cardsOf(ctx)).some((c) => c.pluginId === BOT_ID)) fail("a card for it appeared after her edit");
      last = await pluginOf(ctx, BOT_ID);
      return (last?.state === "running" || last?.state === "enabled") && last.treeHash !== undefined && last.treeHash !== hash ? true : undefined;
    }, async () => `its state is ${last?.state ?? "gone"}; its tree hash ${last?.treeHash === hash ? "never changed" : "changed"}`);
    if (!(await listed()).some(isMine)) fail("after her edit its bot left bot.list");
    // Its next turn, the conversation still one exchange long (inside any compaction's retention window): no
    // compaction, and the prompt has her new words.
    const second = await talk("its turn after her edit");
    if (!second.prompt.includes(BOT_WORDS.second)) fail(`its next turn after her edit doesn't hold her new words in its prompt ("${BOT_WORDS.second}")`);
    if (second.prompt.includes(BOT_WORDS.first)) fail(`its next turn after her edit still holds the old words in its prompt ("${BOT_WORDS.first}")`);
    if ((await cardsOf(ctx)).some((c) => c.pluginId === BOT_ID)) fail("a card for it is waiting after her edit applied");
    said.push("her Edit of its instructions: no card, reloaded; its very next turn's prompt has the new words, not the old (no compaction)");

    // Its tab showing when it is removed: the shell must leave it, so a removed bot's tab isn't the one on the screen.
    const tabShown = async (): Promise<boolean> => {
      for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, `[...document.querySelectorAll('.cl-composer textarea')].some((e) => e.getAttribute('aria-label') === ${JSON.stringify(label)})`).catch(() => false)) === true) return true;
      return false;
    };
    await escape(ctx.cdp);
    await clickShown(ctx, `its row under Bots in the sidebar (to have its tab showing)`, row, BOT_NAME, 30_000);
    await until("its tab showing before the removal", 20_000, async () => ((await tabShown()) ? true : undefined), () => frames(ctx.cdp));
    // Removed by the user (its removal card pressed in the window): its bot leaves bot.list.
    const r = await ctx.rpc.request<{ card?: string }>("plugin.remove", { id: BOT_ID });
    if (r.card !== undefined) await ctx.pressCard("its removal card", (c) => c.id === r.card);
    await until("its bot out of bot.list", 30_000, async () => (!(await listed()).some(isMine) ? true : undefined), async () => `bot.list: ${(await listed()).map((b) => b.id).join(", ")}`);
    // Its sidebar row goes with it, within a few seconds and with no reload: the sidebar and the shell follow `bot_removed`
    // (the SDK's `bots.watch` tells them), and the tab it was showing is left.
    const rowShown = async (): Promise<boolean> => {
      for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, `[...document.querySelectorAll(${JSON.stringify(row)})].some((e) => (e.innerText || '').split('\\n').some((l) => l.trim() === ${JSON.stringify(BOT_NAME)}))`).catch(() => false)) === true) return true;
      return false;
    };
    await until("its row out of the sidebar", 8_000, async () => ((await rowShown()) ? undefined : true), async () => "its row is still under Bots in the sidebar (bot_removed should drop it)");
    await until("its tab left", 8_000, async () => ((await tabShown()) ? undefined : true), async () => "its tab (its composer) is still the one showing after its bot was removed");
    said.push("removed: out of bot.list and, within seconds and with no reload, out of the sidebar, and its tab (showing at the time) was left");
    // Her tab again, for the rows after this one in the same window.
    await toSessionTab(ctx);
    done.push(`9 a bot builds a bot: ${said.join("; ")}`);
  }));

  if (failed.length > 0) fail(`${failed.join(" | ")} (passed: ${done.map((d) => d.split(" ")[0]).join(", ")})`);
  return done.join("; ");
}
