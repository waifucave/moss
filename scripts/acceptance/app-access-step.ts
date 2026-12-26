// OpenSky asks app by app (`packages/core/src/approvals/app-access.ts`), headless, on the real path: the scripted model calls
// js, OpenSky's own process asks the engine over `opensky/access`, and the engine raises the small card. Here it is
// answered over the app's methods, the list in Settings is read back, and a change there counts at once. A coding session's call
// waits for the answer; a bot's is told at once that the answer is open, and the bot hears it as a message. The person's own browser
// is an app like any other: its old name (`cua.browsers.get("extension")`) says so, and Google Chrome, which every runner has, is
// asked for and never allowed, so nothing opens on any screen. What an answer allows is shown with an ordinary app on a runner of
// Linux or Windows: Mousepad or Notepad, opened by OpenSky, asked for by its name, read once allowed, shown in Settings with its icon.
import { desktopLogin } from "./desktop-login";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { callTurn, fail, pluginsListing, until, type ExampleCtx } from "./example-steps";
import { scaled } from "./time-scale";

export const APP_ACCESS_STEP = "OpenSky asks app by app: the person's own browser by its old name is no browser here, and js is told that it is an app, with no card; as an app it is asked for on one small card; refused, js is told, nothing opens, and the next call only offers the browser of MOSS; the list in Settings has the answer, set back to Ask it asks again; a bot isn't held by the question and hears the answer; an ordinary app allowed once is opened and read until the turn ends (Linux and Windows runners); on a Mac where MOSS Screen can't look at apps, one card says what can be done instead";

const CHROME = /^opensky:(?:google-chrome|com\.google\.chrome|(?:.*[\\/])?chrome\.exe)$/i;

interface AccessCard { kind: string; access?: string; accessRow?: string; fields?: Record<string, { text?: string }>; options: { id: string; label?: unknown; more?: boolean }[]; say?: { always?: string } }

/** Where the first call that needs an app spends its time on Windows: OpenSky's driver (a PowerShell that compiles driver.cs) starts with it, inside js's own 30
 *  seconds. The first start on a fresh runner took 16.2 s, the next two 0.6, and finding the app by its name under one (12-26, 51963582980). So a slow first
 *  start is read from OpenSky's own driver, which goes on after js gave up: its age and what it worked. A second one is timed beside it: slow as well, the
 *  computer is slow now; quick, only the first start was. Nothing is opened. */
export async function windowsDriverTimes(home: string, name: string, longest = 60_000): Promise<string> {
  const driver = [...new Bun.Glob("run/**/runtime/drivers/windows/driver.ps1").scanSync({ cwd: home, onlyFiles: true })][0];
  if (driver === undefined) return "OpenSky's Windows driver is not under the home";
  const asked = `Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*driver.ps1*' } | ForEach-Object { '{0:n1} s old, {1:n1} s of processor time' -f ((Get-Date) - $_.CreationDate).TotalSeconds, (($_.KernelModeTime + $_.UserModeTime) / 1e7) }`;
  const own = spawnSync("powershell.exe", ["-NoProfile", "-Command", asked], { encoding: "utf8", timeout: 20_000 }).stdout?.trim().replace(/\s*\r?\n\s*/g, "; ");
  const from = performance.now(), s = (): string => `${((performance.now() - from) / 1000).toFixed(1)} s`;
  const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(home, driver)], { stdio: ["pipe", "pipe", "ignore"] });
  const seen: string[] = [];
  await new Promise<void>((done) => {
    const late = setTimeout(done, longest);
    const end = (): void => { clearTimeout(late); done(); };
    let text = "";
    child.on("error", end).on("exit", end);
    child.stdin.on("error", () => {});
    child.stdout.on("data", (d: Buffer) => {
      text += d.toString();
      for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n")) {
        const line = text.slice(0, at);
        text = text.slice(at + 1);
        if (/"id":\s*1\b/.test(line)) seen.push(`compiled and ready after ${s()}`);
        else if (/"id":\s*2\b/.test(line)) seen.push(`"${name}" looked up after ${s()}`);
        else if (/"id":\s*3\b/.test(line)) { seen.push(`once more after ${s()}`); end(); }
      }
    });
    child.stdin.write([{ id: 1, cmd: "ping" }, { id: 2, cmd: "identify_app", query: name }, { id: 3, cmd: "identify_app", query: name }].map((m) => `${JSON.stringify(m)}\n`).join(""));
  });
  child.kill();
  return `OpenSky's own driver: ${own || "none runs"}; a second one, started after the failure: ${seen.join(", ") || "no answer"}${seen.length < 3 ? ` (ended after ${s()})` : ""}`;
}

export async function appAccessStep(ctx: ExampleCtx, session: string, bot: string): Promise<string> {
  let listed = false;
  try {
    await until("a plugin to list js to the bots (tool.permissions)", scaled(20_000), async () => ((await pluginsListing(ctx, "js").catch(() => [])).length > 0 ? true : undefined));
    listed = true;
  } catch { /* not listed here: said below */ }
  if (!listed) return "not run: no OpenSky plugin lists js in this run (on a macOS source run its helper app is not built)";

  /** `asked`: the question whether an app may be used, answered with `option`. `offered`: the card that offers MOSS's browser instead, answered with `offer`. */
  const answer = async (code: string, option: string, offer: "no" | "builtin" = "no") => {
    const asked: AccessCard[] = [], offered: AccessCard[] = [];
    const from = performance.now();
    const r = await callTurn(ctx, session, "js", { code: `try { ${code} } catch (e) { nodeRepl.write("SAID:" + e.message); }` }, { answer: (c) => {
      const card = c as unknown as AccessCard;
      const isOffer = card.options.some((o) => o.id === "builtin");
      (isOffer ? offered : asked).push(card);
      return isOffer ? offer : option;
    } });
    const took = ((performance.now() - from) / 1000).toFixed(1);
    if (r.result.isError) fail(`js itself failed (the turn took ${took} s, its code: ${code.slice(0, 80)}), with ${asked.length} question(s) whether an app may be used and ${offered.length} offer(s) of MOSS's browser answered: ${r.result.text.slice(0, 300)}${process.platform === "win32" ? `; ${await windowsDriverTimes(ctx.home, "chrome")}` : ""}`);
    return { asked, offered, text: r.result.text.replace(/\s+/g, " ").trim() };
  };
  const rows = async () => {
    const all = await ctx.rpc.request<{ computers: { self: boolean; computer: string; entries: { id: string; title?: string; value?: unknown }[] }[] }>("settings.list", {});
    const here = all.computers.find((c) => c.self) ?? fail("settings.list names no environment of its own");
    return { computer: here!.computer, entries: here!.entries };
  };
  const kept = async (id: string) => (await rows()).entries.find((e) => e.id === id);
  const one = (what: string, asked: AccessCard[], said: string, row: string, question: RegExp, session = "Allow this session") => {
    if (asked.length !== 1) fail(`${what} raised ${asked.length} card(s), expected one; js said: ${said.slice(0, 300) || "nothing"}`);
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
    if (process.env.CI !== "true" || process.platform === "darwin") return "an ordinary app, and with it Allow once: not run here";
    if (!windows && Bun.which("mousepad") === null) return "an ordinary app, and with it Allow once: not run, Mousepad is not installed";
    const name = windows ? "Notepad" : "Mousepad";
    const open = `await cua.getApp("${name}");`;
    const refusedOnce = await answer(open, "refuse");
    const row = refusedOnce.asked[0]?.accessRow ?? fail(`${name}: no card, and js said: ${refusedOnce.text.slice(0, 400)}`);
    try {
      // The desktop's own name for it is on the card (Mousepad's can be "Text Editor"); the row's id says which app it is.
      one(name, refusedOnce.asked, refusedOnce.text, row, /^Allow .+ to use .+\?$/);
      if (!(windows ? /notepad/i : /^opensky:org\.xfce\.mousepad$/).test(row)) fail(`${name}: the card is about ${row}`);
      if (!/does not allow you to use/.test(refusedOnce.text)) fail(`${name} refused, js said: ${refusedOnce.text.slice(0, 300)}`);
      const computer = (await rows()).computer;
      await ctx.rpc.request("settings.set", { computer, id: row, value: "ask" });
      const once = await answer(open, "once");
      one(`${name}, set back to Ask`, once.asked, once.text, row, /^Allow .+ to use .+\?$/);
      if (/^SAID:/.test(once.text) || !/\b(Edit|File)\b/.test(once.text)) fail(`${name} allowed once, js said: ${once.text.slice(0, 400)}`);
      if ((await kept(row))?.value !== "ask") fail(`Settings lists ${JSON.stringify(await kept(row))} after Allow once`);
      const next = await answer(open, "refuse");
      one(`${name}, the turn after Allow once`, next.asked, next.text, row, /^Allow .+ to use .+\?$/);
      await ctx.rpc.request("settings.set", { computer, id: row, value: "always" });
      const allowed = await answer(open, "refuse");
      if (allowed.asked.length > 0) fail(`${name} set to Always allow, the next call still raised a card`);
      if (/^SAID:/.test(allowed.text) || !/\b(Edit|File)\b|no change in the accessibility tree/.test(allowed.text)) fail(`${name} allowed, js said: ${allowed.text.slice(0, 400)}`);
      const { png } = await ctx.rpc.request<{ png: string | null }>("settings.icon", { computer, id: row });
      if (png === null || !png.startsWith("iVBORw0KGgo")) fail(`${name} has no icon in Settings`);
      return `${name}: one card, refused; set back to Ask, allowed once, opened and read, and the next turn asked again; set to Always allow in Settings it was opened and read with no card, and Settings has its icon (${Math.round((png!.length * 3) / 4)} bytes)`;
    } finally {
      spawnSync(windows ? "taskkill" : "pkill", windows ? ["/f", "/im", "notepad.exe"] : ["-x", "mousepad"], { timeout: 10_000 });
    }
  };
  /** The Chrome processes on a runner, where nobody else opens it. */
  const running = (): string | undefined => {
    if (process.env.CI !== "true") return undefined;
    const r = process.platform === "win32" ? spawnSync("tasklist", ["/fi", "imagename eq chrome.exe", "/fo", "csv", "/nh"], { encoding: "utf8", timeout: 20_000 })
      : spawnSync("pgrep", ["-f", process.platform === "darwin" ? "/Google Chrome.app/" : "/opt/google/chrome/"], { encoding: "utf8", timeout: 10_000 });
    return process.platform === "win32" ? [...r.stdout.matchAll(/"chrome\.exe","(\d+)"/gi)].map((m) => m[1]).join(" ") : r.stdout.trim();
  };
  const before = running();
  const nothingOpened = (what: string) => { const now = running(); if (now !== before) fail(`${what}: Google Chrome was opened (its processes: ${now || "none"}; before: ${before || "none"})`); };
  const lines: string[] = [];
  desktopLogin();

  const old = await answer('const own = await cua.browsers.get("extension"); await own.tabs.new("about:blank"); nodeRepl.write("OPENED");', "refuse");
  if (old.asked.length + old.offered.length > 0) fail(`the browser's old name raised ${old.asked.length + old.offered.length} card(s); js said: ${old.text.slice(0, 300)}`);
  if (!/^SAID:There is no browser "extension" here\./.test(old.text) || !/is an app here: open it with cua\.getApp\("Google Chrome"\)/.test(old.text)) fail(`the browser's old name, js said: ${old.text.slice(0, 300)}`);
  nothingOpened("the browser's old name");
  lines.push("the browser's old name: no card, js was told that it is an app");

  // On Windows by its program's name: this run has a home of its own, and Windows then lists almost none of the Start menu, where the name is.
  const browse = `await cua.getApp("${process.platform === "win32" ? "chrome" : "Google Chrome"}"); nodeRepl.write("OPENED");`;
  const refused = await answer(browse, "refuse");
  // A Mac where MOSS Screen can't look at apps: it isn't in a run from source, or has none of macOS's permissions. Then the app can't be asked for yet, and the
  // one card says what the person can do instead. A Mac where it can goes on below.
  if (process.platform === "darwin" && refused.asked.length === 0) {
    const card = refused.offered[0], title = card?.fields?.title?.text ?? "";
    const setup = card?.options.some((o) => o.id === "setup") === true;
    if (refused.offered.length !== 1 || !(setup ? /^Allow .+ to use Google Chrome\?$/ : /^Use .+'s browser instead\?$/).test(title)) fail(`MOSS Screen can't look at apps here: ${refused.offered.length} card(s) ("${title}"), expected the one that says what can be done; js said: ${refused.text.slice(0, 300)}`);
    if (!/^SAID:/.test(refused.text)) fail(`MOSS Screen can't look at apps here, yet js said: ${refused.text.slice(0, 300)}`);
    const chosen = await answer(browse, "refuse", "builtin");
    if (chosen.offered.length !== 1 || !/The person chose MOSS's own browser instead of "Google Chrome"/.test(chosen.text)) fail(`MOSS's browser chosen, js said: ${chosen.text.slice(0, 300)} (${chosen.offered.length} card(s))`);
    nothingOpened("MOSS Screen can't look at apps");
    lines.push(`as an app, where MOSS Screen ${setup ? "has none of macOS's permissions" : "can't run"}: one card, "${title}", nothing opened, and with MOSS's browser chosen js was told to use it; the app's own question, Settings, the bot's part and Allow once: not run here`);
    return lines.join("; ");
  }
  const question = /^Allow .+ to use Google Chrome\?$/;
  const row = refused.asked[0]?.accessRow ?? "";
  one("the person's own browser", refused.asked, `${refused.text}${refused.offered.length > 0 ? ` (and the card shown: ${refused.offered.map((c) => c.fields?.title?.text ?? "no title").join("; ")})` : ""}`, row, question);
  if (!CHROME.test(row)) fail(`the person's own browser: the card is about ${row}`);
  if (!/does not allow you to use "Google Chrome"/.test(refused.text)) fail(`refused, js said: ${refused.text.slice(0, 300)}`);
  if ((await kept(row))?.value !== "refuse") fail(`Settings lists ${JSON.stringify(await kept(row))} after Refuse`);
  nothingOpened("refused");
  const again = await answer(browse, "always", "builtin");
  if (again.asked.length > 0 || again.offered.length !== 1) fail(`after Refuse the next call raised ${again.asked.length} question(s) and ${again.offered.length} offer(s) of MOSS's browser; js said: ${again.text.slice(0, 300)}`);
  if (!/The person chose MOSS's own browser instead of "Google Chrome"/.test(again.text)) fail(`MOSS's browser chosen, js said: ${again.text.slice(0, 300)}`);
  lines.push("as an app, refused: one card, js was told, nothing opened; the next call asked nothing and only offered MOSS's browser, which js was told to use");

  await ctx.rpc.request("settings.set", { computer: (await rows()).computer, id: row, value: "ask" });
  const asks = await answer(browse, "refuse");
  one("the person's own browser, set back to Ask", asks.asked, asks.text, row, question);
  lines.push("set back to Ask: asked again");

  // A bot's own call: it goes on at once, the card stays, and the answer comes to it as a message.
  await ctx.rpc.request("settings.set", { computer: (await rows()).computer, id: row, value: "ask" });
  const pending = async () => (await ctx.rpc.request<{ cards: (AccessCard & { id: string; session?: string })[] }>("card.list", {})).cards.find((c) => c.accessRow === row && c.session === bot);
  const its: AccessCard[] = [];
  const sentSoFar = ctx.requests().length;
  const told = await callTurn(ctx, bot, "js", { code: `try { ${browse} } catch (e) { nodeRepl.write("SAID:" + e.message); }` }, { answer: (card) => { its.push(card as unknown as AccessCard); return "refuse"; } });
  if (!/has not answered yet/.test(told.result.text)) fail(`a bot's call was not told that the answer is open: ${told.result.text.slice(0, 300)}`);
  if (its.length === 0) {
    const card = await until("the bot's card", 20_000, async () => await pending());
    its.push(card);
    await ctx.denyCard(card.id);
  }
  one("a bot's call", its, told.result.text, row, question, "Allow until MOSS restarts");
  // It is said to the bot and not in the person's chat, so it is read where the bot reads it: in what its model is sent.
  const answered = "The person doesn't want you to use Google Chrome";
  await until("the bot to hear the answer", 60_000, async () => (ctx.requests().slice(sentSoFar).some((r) => JSON.stringify(r.body ?? r.lastUserText).includes(answered)) ? true : undefined));
  if (JSON.stringify(await ctx.history(bot)).includes(answered)) fail("the person's chat shows what only the bot is told");
  nothingOpened("a bot's call");
  lines.push("a bot: told at once that the answer is open, its card answered, and it heard the answer");

  lines.push(await ordinaryApp());

  return lines.join("; ");
}
