// A command an agent wrote in its reply, run by the person with one press, in MOSS Code's real window and a real terminal: written and shown it runs
// nothing; the press runs exactly that line in the session's folder, in a tab of its own, with the panel left as it was; what it says stands under the
// block; when it waits for the person, "Type in terminal" leads there with the cursor in it; ended, the block says how. Several lines have Copy alone.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { picture } from "./code-voice-step";
import { fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const RUN_LINE_STEP = "a shell command in an agent's reply: shown it runs nothing, one press on Run runs exactly that line in a terminal of the session, its last lines stand under the block, what waits for the person is answered in the terminal, and the block says how it ended; a block of several lines has Copy alone";

const WINDOWS = process.platform === "win32";
/** Asks one thing, writes it down, and fails. */
const ASKS = WINDOWS
  ? "Write-Host 'Checking the folder' -ForegroundColor Green; Write-Host -NoNewline 'Trust this folder? [y/N] '; $a = [Console]::In.ReadLine(); Set-Content -Path answer.txt -Value $a; Write-Host 'It has no lamps' -ForegroundColor Red; exit 3"
  : "printf '\\033[32mChecking the folder\\033[0m\\n'; printf 'Trust this folder? [y/N] '; read a; echo \"$a\" > answer.txt; printf '\\033[31mIt has no lamps\\033[0m\\n'; exit 3";
/** Says one thing after another for a while. */
const STEPS = WINDOWS
  ? "1..14 | ForEach-Object { Write-Host \"lamp $_ is on\"; Start-Sleep -Seconds 1 }"
  : "for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14; do echo \"lamp $i is on\"; sleep 1; done";
const MARK = WINDOWS ? "powershell" : "sh";
const block = (body: string) => `\`\`\`${MARK}\n${body}\n\`\`\``;
const REPLY = `First check the folder:\n\n${block(ASKS)}\n\nThen turn the lamps on:\n\n${block(STEPS)}\n\nOr both by hand:\n\n${block("cd lamps\necho on")}\n`;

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
  const under = async (i: number): Promise<string> => (await page<string>(`b[${i}].parentElement.querySelector('.cl-conv-shell__said')?.innerText ?? ''`)) ?? "";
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
  const RUN = ".cl-agent-tab[data-place=main] .cl-conv-code [data-run]";

  try {
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the session");
    const folder = join(ctx.userHome, "run-line"), file = join(folder, "answer.txt");
    mkdirSync(folder, { recursive: true });
    session = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/run-line`, model, prompt: `ACCEPTANCE-SAY ${JSON.stringify(REPLY)}`, clientMessageId: randomUUID() }, 30_000)).session;
    await until("the session at rest", 90_000, async () => ((await view()).status === "idle" ? true : undefined));
    await press("the session's row", `[data-session=${JSON.stringify(session)}]`);
    await until("the reply's three blocks, two of them with Run", 30_000, async () => (JSON.stringify(await page("b.map((x) => [x.querySelectorAll('[data-run=rest]').length, x.querySelectorAll('.cl-conv-copy').length])")) === "[[1,1],[1,1],[0,1]]" ? true : undefined), async () => JSON.stringify(await page("b.map((x) => x.innerText)")));
    await sleep(1_500);
    if ((await view()).terminals !== undefined || existsSync(file)) fail("a command ran with nobody's press");
    await picture(ctx, "run-line-rest");
    done.push("three blocks came and nothing ran; the one of several lines has Copy alone");

    await press("Run on the first block", RUN);
    const tab = await until("its terminal in the engine", 30_000, async () => (await view()).terminals?.[0], async () => JSON.stringify(await page("b[0].parentElement.innerText")));
    if (!ASKS.startsWith(tab.title.slice(0, 50))) fail(`the tab is called ${JSON.stringify(tab.title)}`);
    await until("what it asks, under the block, with the way to answer", 30_000, async () => ((await under(0)).includes("Trust this folder? [y/N]") && (await page<number>("b[0].parentElement.querySelectorAll('.cl-conv-shell__type').length")) === 1 ? true : undefined), () => under(0));
    if ((await page<string>("b[0].querySelector('[data-run]').dataset.run")) !== "running") fail("Run didn't turn into the sign of a command that runs");
    if ((await page<boolean>("document.querySelector('.cl-window__panel') !== null")) === true) fail("the closed panel opened by itself");
    await picture(ctx, "run-line-waits");
    done.push("the press ran it in a terminal named after it, and its question stands under the block, in a panel still closed");

    await press("Type in terminal", ".cl-agent-tab[data-place=main] .cl-conv-shell__type");
    const doc = await until("the cursor in its terminal", 30_000, async () => {
      for (const d of await treeDocs(cdp)) if ((await cdp.evaluate(d.session, "document.activeElement?.classList.contains('cl-term__screen') === true && document.activeElement.innerText.includes('Trust this folder?')").catch(() => false)) === true) return d.session;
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
    await until("its end under the block, and Run there again", 30_000, async () => ((await under(0)).includes("Failed with code 3") && (await page<string>("b[0].querySelector('[data-run]').dataset.run")) === "rest" ? true : undefined), () => under(0));
    if (readFileSync(file, "utf8").trim() !== "y") fail(`the session's folder has ${JSON.stringify(readFileSync(file, "utf8"))}`);
    await until("its red line, red under the block", 10_000, async () => ((await page<number>("b[0].parentElement.querySelectorAll('.cl-conv-shell__said [data-style=error]').length")) === 1 ? true : undefined), () => under(0));
    await picture(ctx, "run-line-failed");
    done.push("Type in terminal put the cursor there, the answer reached it in the session's folder, and the block says it failed");

    await press("Run on the second block", RUN, 1);
    await until("its first lines under the block", 30_000, async () => ((await under(1)).includes("lamp 3 is on") ? true : undefined), () => under(1));
    await picture(ctx, "run-line-runs");
    await until("its end", 60_000, async () => ((await under(1)).includes("Finished") ? true : undefined), () => under(1));
    const last = await under(1);
    if (!last.includes("lamp 14 is on") || last.includes("lamp 6 is on")) fail(`under the block stands ${JSON.stringify(last)}`);
    await picture(ctx, "run-line-finished");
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
