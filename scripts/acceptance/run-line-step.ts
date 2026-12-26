// A command an agent wrote in its reply, run by the person with one press, in MOSS Code's real window and a real terminal: written and shown it runs
// nothing; the press runs exactly that line in the session's folder, in a tab of its own, with the panel left as it was; what it says stands under the
// block; when it waits for the person, "Type in terminal" leads there with the cursor in it; ended, the block says how. Several lines have Copy alone.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { picture } from "./code-voice-step";
import { answersTo } from "./fake-anthropic";
import { fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const RUN_LINE_STEP = "a shell command in an agent's reply: shown it runs nothing, one press on Run runs exactly that line in a terminal of the session, its last lines stand under the block, what waits for the person is answered in the terminal, and the block says how it ended; a block of several lines has Copy alone";

const WINDOWS = process.platform === "win32";
const ASKED = "The shop won't start on my computer. What do I have to run?";
/** What lies in the session's folder: one asks a question, writes the answer down and fails; the other says one thing after another for a while. */
const SETUP = WINDOWS
  ? "@echo off\r\necho \x1b[32mSetting up the shop\x1b[0m\r\necho 12 packages to install, 48 MB\r\nset /p a=Go on? [y/N] \r\n>answer.txt echo %a%\r\necho \x1b[31mThe database isn't running\x1b[0m\r\nexit /b 1\r\n"
  : "#!/bin/sh\nprintf '\\033[32mSetting up the shop\\033[0m\\n12 packages to install, 48 MB\\nGo on? [y/N] '\nread a\necho \"$a\" > answer.txt\nprintf '\\033[31mThe database is not running\\033[0m\\n'\nexit 1\n";
const START = WINDOWS
  ? "@echo off\r\nfor /l %%i in (1,1,14) do (\r\necho Page %%i of 14 is ready\r\nping -n 2 127.0.0.1 >nul\r\n)\r\n"
  : "#!/bin/sh\nfor i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14; do echo \"Page $i of 14 is ready\"; sleep 1; done\n";
const SETS_UP = WINDOWS ? "cd shop; .\\setup.cmd" : "cd shop && ./setup";
const STARTS = WINDOWS ? "cd shop; .\\start.cmd --port 4000" : "cd shop && ./start --port 4000";
const MARK = WINDOWS ? "powershell" : "sh";
const block = (body: string) => `\`\`\`${MARK}\n${body}\n\`\`\``;
const REPLY = `Its packages aren't installed yet. Set the shop up once:\n\n${block(SETS_UP)}\n\nThen start it:\n\n${block(STARTS)}\n\nFrom then on you can also do it by hand, in the shop's own folder:\n\n${block(`cd shop\n${WINDOWS ? ".\\start.cmd" : "./start"}`)}\n`;

interface Tab { id: string; title: string; running: boolean; code?: number | null }
interface Seen { status?: string; terminals?: Tab[] }

export async function runLineStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  let session: string | undefined;
  const view = async (): Promise<Seen> => (await rpc.request<{ session: Seen }>("session.get", { id: session })).session;
  /** What the window's own page answers to `js`, on the page's blocks (`b`). */
  const page = async <T,>(js: string): Promise<T | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const says = await cdp.evaluate(d.session, `(() => { const b = [...document.querySelectorAll('.cl-agent-tab[data-place=main] .cl-conv-code')]; return b.length === 0 ? '' : JSON.stringify(${js}); })()`).catch(() => "");
      if (typeof says === "string" && says !== "") return JSON.parse(says) as T;
    }
    return undefined;
  };
  const under = async (i: number): Promise<string> => (await page<string>(`b[${i}].parentElement.querySelector('.cl-conv-shell__under')?.innerText ?? ''`)) ?? "";
  const press = async (what: string, selector: string, nth = 0): Promise<void> => {
    const at = await until(what, 30_000, async () => {
      for (const d of await treeDocs(cdp)) {
        // (Brought into view first, as a person scrolls to it.)
        const there = await cdp.evaluate(d.session, `(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})][${nth}]; if (!e) return ''; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return r.width > 0 ? JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }) : ''; })()`).catch(() => "");
        if (typeof there === "string" && there !== "") return { doc: d.session, ...(JSON.parse(there) as { x: number; y: number }) };
      }
      return undefined;
    }, async () => JSON.stringify(await page("document.querySelector('.cl-agent-tab[data-place=main]').innerText.slice(0, 600)")));
    await cdp.click(at.doc, at.x, at.y);
  };
  /** The conversation alone, as the owner is shown it: the row's other sessions are no part of it. */
  const shot = async (what: string) => {
    const at = await page<{ x: number; y: number; width: number; height: number }>("(() => { const r = document.querySelector('.cl-agent-tab[data-place=main]').getBoundingClientRect(); const under = document.querySelector('.cl-window__bar')?.getBoundingClientRect().bottom ?? r.y; return { x: r.x, y: Math.max(r.y, under), width: r.width, height: r.bottom - Math.max(r.y, under) }; })()");
    await picture(ctx, what, at);
  };
  const RUN = ".cl-agent-tab[data-place=main] .cl-conv-code [data-run]";

  try {
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the session");
    const folder = join(ctx.userHome, "run-line"), file = join(folder, "shop", "answer.txt");
    mkdirSync(join(folder, "shop"), { recursive: true });
    for (const [name, text] of [["setup", SETUP], ["start", START]] as const) writeFileSync(join(folder, "shop", WINDOWS ? `${name}.cmd` : name), text, { mode: 0o755 });
    answersTo(ASKED, REPLY, "Starting the shop");
    session = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/run-line`, model, prompt: ASKED, clientMessageId: randomUUID() }, 30_000)).session;
    await until("the session at rest", 90_000, async () => ((await view()).status === "idle" ? true : undefined));
    await press("the session's row", `[data-session=${JSON.stringify(session)}]`);
    await until("the reply's three blocks, two of them with Run", 30_000, async () => (JSON.stringify(await page("b.map((x) => [x.querySelectorAll('[data-run=rest]').length, x.querySelectorAll('.cl-conv-copy').length])")) === "[[1,1],[1,1],[0,1]]" ? true : undefined), async () => JSON.stringify(await page("b.map((x) => x.innerText)")));
    await sleep(1_500);
    if ((await view()).terminals !== undefined || existsSync(file)) fail("a command ran with nobody's press");
    // (A name stands over the block of several lines alone; Run and Copy stand on a command's own first line.)
    const looks = await page<{ name: boolean; line: number; run: number }[]>("b.slice(0, 2).map((x) => { const m = (e) => { const r = e.getBoundingClientRect(); return r.y + r.height / 2; }, t = document.createRange(); t.selectNodeContents(x.querySelector('code')); const f = t.getClientRects()[0]; return { name: x.querySelector('.cl-conv-code__lang').getClientRects().length > 0, line: f.y + f.height / 2, run: m(x.querySelector('[data-run]')) }; })") ?? [];
    if (looks.length !== 2 || looks.some((l) => l.name || Math.abs(l.line - l.run) > 2)) fail(`a command's block looks like ${JSON.stringify(looks)}`);
    await shot("run-line-rest");
    done.push("three blocks came and nothing ran; the one of several lines has Copy alone");

    await press("Run on the first block", RUN);
    const tab = await until("its terminal in the engine", 30_000, async () => (await view()).terminals?.[0], async () => JSON.stringify(await page("b[0].parentElement.innerText")));
    if (tab.title !== SETS_UP) fail(`the tab is called ${JSON.stringify(tab.title)}`);
    await until("what it asks, under the block, with the way to answer", 30_000, async () => ((await under(0)).includes("Go on? [y/N]") && (await page<number>("b[0].parentElement.querySelectorAll('.cl-conv-shell__type').length")) === 1 ? true : undefined), () => under(0));
    if ((await page<string>("b[0].querySelector('[data-run]').dataset.run")) !== "running") fail("Run didn't turn into the sign of a command that runs");
    if ((await page<boolean>("document.querySelector('.cl-window__panel') !== null")) === true) fail("the closed panel opened by itself");
    const gaps = await page<number[]>("(() => { const r = (s) => b[0].parentElement.querySelector(s).getBoundingClientRect(), said = r('.cl-conv-shell__under'), code = b[0].getBoundingClientRect(); return [said.top - code.bottom, r('.cl-conv-shell__type').top - said.bottom, said.width - code.width]; })()") ?? [];
    if (gaps.length !== 3 || Math.abs(gaps[0]! - 5) > 1 || Math.abs(gaps[1]! - 5) > 1 || Math.abs(gaps[2]!) > 1) fail(`the output and the button stand ${JSON.stringify(gaps)} from what is over them`);
    await shot("run-line-waits");
    done.push("the press ran it in a terminal named after it, and its question stands under the block, in a panel still closed");

    await press("Type in terminal", ".cl-agent-tab[data-place=main] .cl-conv-shell__type");
    const doc = await until("the cursor in its terminal", 30_000, async () => {
      for (const d of await treeDocs(cdp)) if ((await cdp.evaluate(d.session, "document.activeElement?.classList.contains('cl-term__screen') === true && document.activeElement.innerText.includes('Go on?')").catch(() => false)) === true) return d.session;
      return undefined;
    });
    if (ctx.pressKey === undefined) fail("this run can't press a key in the window (no MOSS_TEST_KEY_FILE)");
    // (The two halves of one press, as in agent-terminal-step.ts.)
    const key = async (name: string, dom: { key: string; code: string; windowsVirtualKeyCode: number; text: string }) => {
      const seenBy = () => ctx.appLog().split(`keys: pressed ${name} in the window`).length, before = seenBy();
      ctx.pressKey!(name, []);
      await until(`the app seeing ${name} pressed`, 10_000, async () => (seenBy() > before ? true : undefined));
      const { text, ...of } = dom;
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text, ...of }, doc);
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...of }, doc);
    };
    await key("y", { key: "y", code: "KeyY", windowsVirtualKeyCode: 89, text: "y" });
    await until("the letter in the terminal", 10_000, async () => ((await under(0)).includes("[y/N] y") ? true : undefined), () => under(0));
    await key("Return", { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await until("its end under the block, and Run there again", 30_000, async () => ((await under(0)).includes("Failed with code 1") && (await page<string>("b[0].querySelector('[data-run]').dataset.run")) === "rest" ? true : undefined), () => under(0));
    if (readFileSync(file, "utf8").trim() !== "y") fail(`the session's folder has ${JSON.stringify(readFileSync(file, "utf8"))}`);
    await until("its red line, red under the block", 10_000, async () => ((await page<number>("b[0].parentElement.querySelectorAll('.cl-conv-shell__under [data-style=error]').length")) === 1 ? true : undefined), () => under(0));
    await shot("run-line-failed");
    done.push("Type in terminal put the cursor there, the answer reached it in the session's folder, and the block says it failed");

    await press("Run on the second block", RUN, 1);
    await until("its first lines under the block", 30_000, async () => ((await under(1)).includes("Page 3 of 14") ? true : undefined), () => under(1));
    await shot("run-line-runs");
    await until("its end", 60_000, async () => ((await under(1)).includes("Finished") ? true : undefined), () => under(1));
    const last = await under(1);
    if (!last.includes("Page 14 of 14") || last.includes("Page 6 of 14")) fail(`under the block stands ${JSON.stringify(last)}`);
    await shot("run-line-finished");
    if ((await view()).terminals?.length !== 2) fail("the second command has no terminal of its own");
    done.push("the second ran in a terminal of its own: its last eight lines, then that it finished");
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    if (session !== undefined) await rpc.request("session.delete", { id: session, confirm: true }).catch(() => undefined);
    await toSessionTab(ctx).catch(() => undefined);
  }
}
