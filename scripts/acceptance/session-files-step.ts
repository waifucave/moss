// A file and a picture with a person's message in MOSS Code, in a real window: pasted into a coding session's box, and into the box a session is
// started from. Each stands above the words, and the press on Send brings both to the session's agent, the file with what it holds.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { picture } from "./code-voice-step";
import { clickExact, fail, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const SESSION_FILES_STEP = "a file and a picture with a message in MOSS Code: pasted into a coding session's box they stand above the words, and one press on Send brings the words, the picture and the file with what it holds to the session; the same with the first message of a session started on the new session page";

const BOX = ".cl-composer textarea";
const START_BOX = ".cv-start__field";
/** A picture of one point. */
const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

interface Message { type?: string; text?: string; images?: { path: string }[]; files?: { path: string }[] }

export async function sessionFilesStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  const sessions: string[] = [];
  const find = async (selector: string): Promise<{ doc: string; x: number; y: number } | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const c = await cdp.centerOf(d.session, selector).catch(() => undefined);
      if (c !== undefined) return { doc: d.session, ...c };
    }
    return undefined;
  };
  const coding = async () => (await rpc.request<{ sessions: { id: string }[] }>("session.list", { kinds: ["coding"] })).sessions.map((s) => s.id);
  const said = async (id: string, words: string): Promise<Message | undefined> => (await ctx.history(id) as Message[]).find((e) => e.type === "user_message" && (e.text ?? "").startsWith(words));
  /** Pastes a file holding `holds` and a picture into `box`, writes `words`, and presses `button` once both stand there. */
  const send = async (box: string, chips: string, button: string, words: string, holds: string): Promise<string> => {
    const at = await until(`the box ${box}`, 30_000, () => find(box));
    await cdp.click(at.doc, at.x, at.y);
    await cdp.evaluate(at.doc, `(() => {
      const d = new DataTransfer();
      d.items.add(new File([${JSON.stringify(holds)}], "plan.txt", { type: "text/plain" }));
      d.items.add(new File([Uint8Array.from(atob("${DOT}"), (c) => c.charCodeAt(0))], "dot.png", { type: "image/png" }));
      document.querySelector('${box}').dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
    })()`);
    const chipsNow = async () => String(await cdp.evaluate(at.doc, `[...document.querySelectorAll('${chips} > li')].map((e) => e.title).sort().join(", ")`));
    await until("the file and the picture above the words", 15_000, async () => ((await chipsNow()) === "dot.png, plan.txt" ? true : undefined), async () => `what stands there: "${await chipsNow()}"`);
    await cdp.send("Input.insertText", { text: words }, at.doc);
    await until(`Send, ready (${button})`, 20_000, async () => ((await cdp.evaluate(at.doc, `(() => { const b = document.querySelector('${button}'); return b !== null && !b.disabled; })()`)) === true ? true : undefined),
      async () => String(await cdp.evaluate(at.doc, `document.querySelector('${box}').closest('.cl-composer, .cv-start')?.innerText ?? ''`)).slice(0, 400));
    await picture(ctx, box === BOX ? "files-session" : "files-start");
    const press = await until("Send", 10_000, () => find(button));
    await cdp.click(press.doc, press.x, press.y);
    return at.doc;
  };
  /** The message in the session, with its picture and its file; the file lies where the agent runs and holds what was sent. */
  const arrived = async (id: string, words: string, holds: string, computer: string, doc: string): Promise<void> => {
    const m = await until("the message in the session", 60_000, () => said(id, words), async () => `the window says "${String(await cdp.evaluate(doc, "[...document.querySelectorAll('[role=alert]')].map((e) => e.textContent).join(' | ')").catch(() => ""))}"`);
    if (m.images?.length !== 1 || m.files?.length !== 1) fail(`the message came with ${m.images?.length ?? 0} picture(s) and ${m.files?.length ?? 0} file(s): ${JSON.stringify(m.text)}`);
    const path = m.files![0]!.path;
    const on = path.startsWith(`home/${computer}/`) ? join(ctx.userHome, path.slice(`home/${computer}/`.length)) : path;
    if (!existsSync(on) || readFileSync(on, "utf8") !== holds) fail(`the file at ${path} isn't what was sent`);
  };

  try {
    const computer = (await rpc.request<{ computers: { name: string; link?: string }[] }>("computer.list", {})).computers.find((c) => c.link === "self")?.name ?? fail("computer.list has no computer of its own");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the coding session");
    mkdirSync(join(ctx.userHome, "session-files"), { recursive: true });
    const id = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/session-files`, model }, 60_000)).session;
    sessions.push(id);
    await toSessionTab(ctx, id);
    const doc = await send(BOX, ".cl-composer__attachments", ".cl-composer__send", "Read the plan I send along", "the plan, in a session");
    await arrived(id, "Read the plan I send along", "the plan, in a session", computer, doc);
    await until("the box empty again", 15_000, async () => ((await cdp.evaluate(doc, `document.querySelector('${BOX}').value === '' && document.querySelector('.cl-composer__attachments') === null`)) === true ? true : undefined));
    done.push("pasted into a session's box, a file and a picture stood above the words and came with them, the file as it was; the box was empty after");

    const had = await coding();
    await clickExact(cdp, "the sidebar's New session", ".cl-sidebar__action", "New session");
    const start = await send(START_BOX, ".cv-start__pictures", ".cv-start__send", "Start with the plan I send along", "the plan, first thing");
    const made = await until("the session started from the page", 60_000, async () => (await coding()).find((s) => !had.includes(s)), async () => String(await cdp.evaluate(start, "document.querySelector('.cv-start')?.innerText ?? ''").catch(() => "")).slice(0, 400));
    sessions.push(made);
    await arrived(made, "Start with the plan I send along", "the plan, first thing", computer, start);
    done.push("the same came with the first message of a session started on the new session page");
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    for (const s of sessions) await rpc.request("session.stop", { id: s }).catch(() => undefined);
    await toSessionTab(ctx).catch(() => undefined);
  }
}
