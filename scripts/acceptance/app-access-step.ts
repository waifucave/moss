// OpenSky asks app by app (`packages/core/src/approvals/app-access.ts`), headless, on the real path: the scripted model calls
// js, OpenSky's own process asks the engine over `opensky/access`, and the engine raises the small card. Here it is
// answered over the app's methods, the list in Settings is read back, and a change there counts at once. A coding session's call
// waits for the answer; a bot's is told at once that the answer is open, and the bot hears it as a message. The person's
// own browser is what is asked for, as every system has it and nothing has to be opened: refused, js says so; allowed once, js goes
// on to a browser that isn't connected in this run. On a runner of Linux or Windows an ordinary app follows: Mousepad or Notepad, opened by
// OpenSky, asked for by its name, read once allowed, and shown in Settings with its own icon.
import { spawnSync } from "node:child_process";
import { callTurn, fail, pluginsListing, until, type ExampleCtx } from "./example-steps";
import { scaled } from "./time-scale";

export const APP_ACCESS_STEP = "OpenSky asks app by app: js asks for the person's own browser on one small card; refused, js is told and the next call asks nothing; the list in Settings has the answer, set back to Ask it asks again, and allowed once js goes on; a bot isn't held by the question and hears the answer";

const BROWSER = "opensky:browser-extension";

interface AccessCard { kind: string; access?: string; accessRow?: string; fields?: Record<string, { text?: string }>; options: { id: string; label?: unknown; more?: boolean }[]; say?: { always?: string } }

export async function appAccessStep(ctx: ExampleCtx, session: string, bot: string): Promise<string> {
  let listed = false;
  try {
    await until("a plugin to list js to the bots (tool.permissions)", scaled(20_000), async () => ((await pluginsListing(ctx, "js").catch(() => [])).length > 0 ? true : undefined));
    listed = true;
  } catch { /* not listed here: said below */ }
  if (!listed) return "not run: no OpenSky plugin lists js in this run (on a macOS source run its helper app is not built)";

  const answer = async (code: string, option: string) => {
    const asked: AccessCard[] = [];
    const r = await callTurn(ctx, session, "js", { code: `try { ${code} } catch (e) { nodeRepl.write("SAID:" + e.message); }` }, { answer: (card) => { asked.push(card as unknown as AccessCard); return option; } });
    if (r.result.isError) fail(`js itself failed: ${r.result.text.slice(0, 300)}`);
    return { asked, text: r.result.text.replace(/\s+/g, " ").trim() };
  };
  const rows = async () => {
    const all = await ctx.rpc.request<{ computers: { self: boolean; computer: string; entries: { id: string; title?: string; value?: unknown }[] }[] }>("settings.list", {});
    const here = all.computers.find((c) => c.self) ?? fail("settings.list names no environment of its own");
    return { computer: here!.computer, entries: here!.entries };
  };
  const kept = async (id: string) => (await rows()).entries.find((e) => e.id === id);
  const one = (what: string, asked: AccessCard[], row: string, question: RegExp, session = "Allow this session") => {
    if (asked.length !== 1) fail(`${what} raised ${asked.length} card(s), expected one`);
    const card = asked[0]!;
    const title = card.fields?.title?.text ?? "";
    if (card.access !== "app" || card.accessRow !== row || !question.test(title)) fail(`${what}: the card asks ${JSON.stringify({ access: card.access, row: card.accessRow, title })}`);
    const [first, ...more] = card.options;
    if (first?.id !== "always" || first.more === true || more.map((o) => o.id).join(" ") !== "session once refuse" || more.some((o) => o.more !== true)) fail(`${what}: its answers are ${JSON.stringify(card.options)}`);
    if (more[0]!.label !== session) fail(`${what}: its second answer reads ${JSON.stringify(more[0]!.label)}, not "${session}"`);
    if (!/all bots/.test(card.say?.always ?? "")) fail(`${what}: the card doesn't say how far Always allow reaches`);
  };
  // Only on a runner: elsewhere it would open an app on somebody's screen.
  const ordinaryApp = async (): Promise<string> => {
    const windows = process.platform === "win32";
    if (process.env.CI !== "true" || process.platform === "darwin") return "an ordinary app: not run here";
    if (!windows) {
      if (Bun.which("mousepad") === null) return "an ordinary app: not run, Mousepad is not installed";
      // What a desktop's login does, and this display had none: the person's service manager learns where the desktop is.
      // It is asked at its own socket: this run's session bus is a private one, which has no service manager on it.
      const { DBUS_SESSION_BUS_ADDRESS: bus, ...env } = process.env;
      const names = Object.entries({ DISPLAY: env.DISPLAY, XAUTHORITY: env.XAUTHORITY, DBUS_SESSION_BUS_ADDRESS: bus }).flatMap(([k, v]) => (v ? [`${k}=${v}`] : []));
      const told = spawnSync("systemctl", ["--user", "set-environment", ...names], { encoding: "utf8", timeout: 10_000, env: { ...env, XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}` } });
      if (told.status !== 0) fail(`the runner's service manager didn't take the display: ${told.stderr || told.error}`);
    }
    const name = windows ? "Notepad" : "Mousepad";
    const open = `await cua.getApp("${name}");`;
    const refusedOnce = await answer(open, "refuse");
    const row = refusedOnce.asked[0]?.accessRow ?? fail(`${name}: no card, and js said: ${refusedOnce.text.slice(0, 400)}`);
    try {
      // The desktop's own name for it is on the card (Mousepad's can be "Text Editor"); the row's id says which app it is.
      one(name, refusedOnce.asked, row, /^Allow .+ to use .+\?$/);
      if (!(windows ? /notepad/i : /^opensky:org\.xfce\.mousepad$/).test(row)) fail(`${name}: the card is about ${row}`);
      if (!/does not allow OpenSky/.test(refusedOnce.text)) fail(`${name} refused, js said: ${refusedOnce.text.slice(0, 300)}`);
      const computer = (await rows()).computer;
      await ctx.rpc.request("settings.set", { computer, id: row, value: "always" });
      const allowed = await answer(open, "refuse");
      if (allowed.asked.length > 0) fail(`${name} set to Always allow, the next call still raised a card`);
      if (/^SAID:/.test(allowed.text) || !/\b(Edit|File)\b/.test(allowed.text)) fail(`${name} allowed, js said: ${allowed.text.slice(0, 400)}`);
      const { png } = await ctx.rpc.request<{ png: string | null }>("settings.icon", { computer, id: row });
      if (png === null || !png.startsWith("iVBORw0KGgo")) fail(`${name} has no icon in Settings`);
      return `${name}: one card, refused; set to Always allow in Settings it was opened and read with no card, and Settings has its icon (${Math.round((png!.length * 3) / 4)} bytes)`;
    } finally {
      spawnSync(windows ? "taskkill" : "pkill", windows ? ["/f", "/im", "notepad.exe"] : ["-x", "mousepad"], { timeout: 10_000 });
    }
  };
  const lines: string[] = [];
  const browse = 'const own = await cua.browsers.get("extension"); await own.tabs.new("about:blank"); nodeRepl.write("OPENED");';

  const refused = await answer(browse, "refuse");
  one("the person's own browser", refused.asked, BROWSER, /^Allow .+ to use your own browser\?$/);
  if (!/does not allow OpenSky/.test(refused.text)) fail(`refused, js said: ${refused.text.slice(0, 300)}`);
  if ((await kept(BROWSER))?.value !== "refuse") fail(`Settings lists ${JSON.stringify(await kept(BROWSER))} after Refuse`);
  const again = await answer(browse, "always");
  if (again.asked.length > 0 || !/does not allow OpenSky/.test(again.text)) fail(`after Refuse the next call raised ${again.asked.length} card(s) and said: ${again.text.slice(0, 300)}`);
  lines.push("refused: one card, js was told, the next call asked nothing");

  await ctx.rpc.request("settings.set", { computer: (await rows()).computer, id: BROWSER, value: "ask" });
  const once = await answer(browse, "once");
  one("the person's own browser, set back to Ask", once.asked, BROWSER, /^Allow .+ to use your own browser\?$/);
  if (/does not allow OpenSky|has not answered/.test(once.text)) fail(`allowed once, js was still refused: ${once.text.slice(0, 300)}`);
  if ((await kept(BROWSER))?.value !== "ask") fail(`Settings lists ${JSON.stringify(await kept(BROWSER))} after Allow once`);
  const next = await answer(browse, "refuse");
  if (next.asked.length !== 1) fail(`Allow once held past its turn: the next one raised ${next.asked.length} card(s)`);
  lines.push(`set back to Ask: asked again, allowed once and js went on (${once.text.slice(0, 80)}), the next turn asked again`);

  // A bot's own call: it goes on at once, the card stays, and the answer comes to it as a message.
  await ctx.rpc.request("settings.set", { computer: (await rows()).computer, id: BROWSER, value: "ask" });
  const pending = async () => (await ctx.rpc.request<{ cards: (AccessCard & { id: string; session?: string })[] }>("card.list", {})).cards.find((c) => c.accessRow === BROWSER && c.session === bot);
  const its: AccessCard[] = [];
  const told = await callTurn(ctx, bot, "js", { code: `try { ${browse} } catch (e) { nodeRepl.write("SAID:" + e.message); }` }, { answer: (card) => { its.push(card as unknown as AccessCard); return "refuse"; } });
  if (!/has not answered yet/.test(told.result.text)) fail(`a bot's call was not told that the answer is open: ${told.result.text.slice(0, 300)}`);
  if (its.length === 0) {
    const card = await until("the bot's card", 20_000, async () => await pending());
    its.push(card);
    await ctx.denyCard(card.id);
  }
  one("a bot's call", its, BROWSER, /^Allow .+ to use your own browser\?$/, "Allow until MOSS restarts");
  await until("the bot to hear the answer", 60_000, async () => (JSON.stringify(await ctx.history(bot)).includes("The person doesn't want you to use their own browser") ? true : undefined));
  lines.push("a bot: told at once that the answer is open, its card answered, and it heard the answer");

  lines.push(await ordinaryApp());

  return lines.join("; ");
}
