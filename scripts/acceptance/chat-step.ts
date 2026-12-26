// A chat in MOSS Code, in a real window (spec §9.4 "A chat"): started from the switch at the top of the sidebar, with a folder of its own its
// commands run in without a card; a message of it written anew, its two versions, and both gone with one delete. On Windows a chat has no
// commands (spec §9.4): the page says so, the agent is offered none, and it writes the chat's file with its file tool.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { picture } from "./code-voice-step";
import { fail, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const CHAT_STEP = "a chat in MOSS Code: started with the switch at the top, its command runs in the chat's own folder without a card; a message written anew goes on from there, both versions are reached with the arrows, the sidebar has one row for them, and one delete takes both with their folders";

/** What of a session this row reads. */
interface Listed { id: string; status?: string; chat?: { version?: { root: string } } }

const START_BOX = ".cv-start__field";
const COMMANDS = process.platform !== "win32";
const NO_COMMANDS = "On Windows, use a session in a folder to run commands because chats can’t limit them to your chosen files.";
const MADE = "eggs and flour";
const FIRST = "ACCEPTANCE-TAG-PLAINBREAD", ANEW = "ACCEPTANCE-TAG-SWEETBREAD";

/** The conversation's rows in their order, those far out of view too: a row off screen isn't laid out (`content-visibility`), and `innerText` leaves it out. */
export const ROWS_JS = "(() => { const rows = [...document.querySelectorAll('.cl-conv__unit')].filter((u) => u.checkVisibility()); return rows.length === 0 ? '' : JSON.stringify(rows.map((u) => u.textContent)); })()";

/** Whether `line` stands in the conversation once more than the `before` times it did, with an answer under it, below `answered`. */
export function toldOnce(text: string, line: string, before: number, answered: string): boolean {
  const last = text.slice(text.lastIndexOf(answered) + answered.length).split(line);
  return text.includes(answered) && text.split(line).length - 1 === before + 1 && last.length === 2 && last[1]!.includes("ACCEPTANCE-REPLY-OK");
}

export async function chatStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  let first: string | undefined;
  const chats = async () => (await rpc.request<{ sessions: Listed[] }>("session.list", { kinds: ["coding"] })).sessions.filter((s) => s.chat !== undefined);
  /** What each document of the window answers to `js`, those that answer nothing left out. */
  const seen = async (js: string): Promise<{ doc: string; says: string }[]> => (await Promise.all((await treeDocs(cdp)).map(async (d) => ({ doc: d.session, says: String((await cdp.evaluate(d.session, js).catch(() => "")) ?? "") })))).filter((x) => x.says !== "");
  const talk = async () => (await seen("document.querySelector('.cl-conv__viewport')?.innerText ?? ''")).map((x) => x.says).join(" | ");
  const press = async (what: string, selector: string, text?: string): Promise<string> => {
    const at = await until(what, 30_000, async () => {
      for (const d of await treeDocs(cdp)) {
        const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
        if (c !== undefined) return { doc: d.session, ...c };
      }
      return undefined;
    }, async () => `the conversation says: ${(await talk()).slice(-400)}`);
    await cdp.click(at.doc, at.x, at.y);
    return at.doc;
  };
  const shows = (words: string) => until(`"${words}" in the conversation`, 60_000, async () => ((await talk()).includes(words) ? true : undefined), async () => (await talk()).slice(-500));
  const folder = (id: string) => join(dirname(resolve(ctx.home)), `${basename(resolve(ctx.home))}-chats`, id);

  try {
    const had = new Set((await chats()).map((s) => s.id));
    await press("the switch to the chats", ".cl-sidebar__switch-option[aria-label^=Chats]");
    const box = await until("the box that starts a chat", 30_000, async () => (await seen(`document.querySelector('${START_BOX}') !== null && document.querySelector('.cv-start__under')?.innerText.includes('Folder') ? 'yes' : ''`))[0]?.doc);
    const told = (await seen("[...document.querySelectorAll('.cv-start__line')].map((e) => e.innerText).join(' ')")).map((x) => x.says).join(" ");
    if (told.includes(NO_COMMANDS) === COMMANDS) fail(`the page where a chat starts ${COMMANDS ? "says that chats run no commands, and here they do" : `doesn't say that chats run no commands here: ${JSON.stringify(told)}`}`);
    await picture(ctx, "chat-start");
    await press("the box", START_BOX);
    await cdp.send("Input.insertText", { text: `ACCEPTANCE-CALL Bash ${JSON.stringify({ command: `printf '${MADE}' > list.txt && cat list.txt`, description: "Write the list" })}` }, box);
    await until("Send, ready", 20_000, async () => ((await cdp.evaluate(box, "(() => { const b = document.querySelector('.cv-start__send'); return b !== null && !b.disabled; })()")) === true ? true : undefined));
    await press("Send", ".cv-start__send");
    const made = await until("the chat in the engine's list", 60_000, async () => (await chats()).find((s) => !had.has(s.id)));
    const one = made.id;
    first = one;
    const list = join(folder(one), "list.txt");
    if (!COMMANDS) {
      await shows("ACCEPTANCE-NO-CALL-TOOL Bash");
      await until("the chat at rest", 60_000, async () => ((await chats()).find((s) => s.id === one)?.status === "idle" ? true : undefined));
      if (existsSync(list)) fail("a chat with no commands ran one");
      await rpc.request("session.send", { id: one, message: { text: `ACCEPTANCE-CALL Write ${JSON.stringify({ file_path: list, content: MADE })}`, clientMessageId: crypto.randomUUID() } });
    }
    await until(`the file its ${COMMANDS ? "command" : "file tool"} wrote, in the chat's own folder`, 90_000, () => (existsSync(list) && readFileSync(list, "utf8") === MADE ? true : undefined), async () => {
      const cards = (await rpc.request<{ cards: { kind: string; session?: string }[] }>("card.list", {})).cards.filter((c) => c.session === first);
      return `${cards.length} card(s) of the chat wait; the conversation says: ${(await talk()).slice(-400)}`;
    });
    if ((await rpc.request<{ cards: { session?: string }[] }>("card.list", {})).cards.some((c) => c.session === one)) fail("the chat asked with a card for a file in its own folder");
    done.push(COMMANDS ? "a chat started with the switch wrote a file with a command, in its own folder and with no card"
      : "the page said that chats run no commands here; a chat started with the switch was offered none, and wrote a file with its file tool, in its own folder and with no card");

    const rest = (id: string) => until("the chat at rest", 60_000, async () => ((await chats()).find((s) => s.id === id)?.status === "idle" ? true : undefined));
    await rest(one);
    // A command goes on after its turn; when it ends, the agent's answer comes with nobody writing.
    const AFTER = "Background work finished";
    if (COMMANDS) {
      await rpc.request("session.send", { id: first, message: { text: `ACCEPTANCE-CALL Bash ${JSON.stringify({ command: "sleep 5", run_in_background: true, description: "Wait a little" })}`, clientMessageId: crypto.randomUUID() } });
      await until("the answer that comes by itself, under its line", 90_000, async () => ((await talk()).split(AFTER)[1]?.includes("ACCEPTANCE-REPLY-OK") ? true : undefined), async () => (await talk()).slice(-600));
      await picture(ctx, "chat-by-itself");
      await rest(one);
      done.push("a command that ended after its turn brought the agent's answer by itself");
    }
    // An agent it sends off works in the background: the next message is answered meanwhile, and what the agent did is told by itself. (Its order is spelled
    // so that the pretend model doesn't take it for the session's own.)
    // (And long, so the line of the command before is far out of view by the end, whatever this environment is called.)
    // (With no commands it is at work with a long answer instead.)
    const order = !COMMANDS ? "ACCEPTANCE-STREAM-4" : `ACCEPTANCE-CALL Bash ${JSON.stringify({ command: "sleep 12 && printf plan > plan.txt", description: `Write the plan down${", and every step of it".repeat(30)}` })}`;
    const sent = JSON.stringify({ description: "Write the plan", prompt: order, subagent_type: "general-purpose" }).replace(/ACCEPTANCE-(CALL|STREAM)/, "ACCEPTANCE\\u002d$1");
    await rpc.request("session.send", { id: first, message: { text: `ACCEPTANCE-CALL Agent ${sent}`, clientMessageId: crypto.randomUUID() } });
    // (While it works its row says so; "Started" comes when it is done, too late for the next message.)
    await shows("Running an agent");
    await rest(one);
    await rpc.request("session.send", { id: first, message: { text: FIRST, clientMessageId: crypto.randomUUID() } });
    await shows(`ACCEPTANCE-REPLY-OK ${FIRST}`);
    await rest(one);
    await picture(ctx, "chat-agent-away");
    const before = COMMANDS ? 1 : 0;
    const spoken = async () => (await seen(ROWS_JS)).map((x) => (JSON.parse(x.says) as string[]).join("\n"));
    if (COMMANDS ? existsSync(join(folder(one), "plan.txt")) : (await spoken()).some((t) => t.includes(AFTER))) fail("the agent was done before the next message was answered, so this showed nothing");
    if (COMMANDS) await until("the file the agent wrote", 90_000, () => (existsSync(join(folder(one), "plan.txt")) ? true : undefined));
    await until("what the agent did, told by itself", 90_000, async () => ((await spoken()).some((t) => toldOnce(t, AFTER, before, `ACCEPTANCE-REPLY-OK ${FIRST}`)) ? true : undefined), async () => (await spoken()).map((t) => t.slice(-600)).join(" | "));
    const laidOut = (await talk()).split(AFTER).length - 1;
    await rest(one);
    done.push(`an agent worked in the background while the next message was answered${COMMANDS ? ", wrote its file in the chat's folder" : ""}, and its end was told by itself, once (${laidOut} of the ${before + 1} line(s) "${AFTER}" near enough to the view to be laid out)`);
    // (Every message of the person's has an Edit: the last one's, scrolled to as a person does.)
    const { doc, x, y } = await until("Edit, under the last message", 30_000, async () => {
      for (const d of await treeDocs(cdp)) {
        const at = await cdp.evaluate(d.session, `(() => { const b = [...document.querySelectorAll('.cl-conv-user')].filter((m) => m.innerText.includes(${JSON.stringify(FIRST)})).at(-1)?.querySelector('[data-asked=edit]'); if (!b) return ''; b.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = b.getBoundingClientRect(); return r.width > 0 ? JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) : ''; })()`).catch(() => "");
        if (typeof at === "string" && at !== "") return { doc: d.session, ...(JSON.parse(at) as { x: number; y: number }) };
      }
      return undefined;
    });
    await cdp.click(doc, x, y);
    await until("the message as a field", 10_000, async () => ((await cdp.evaluate(doc, `document.querySelector('.cl-conv-user__field')?.value === ${JSON.stringify(FIRST)}`)) === true ? true : undefined), async () => `the field says: ${String(await cdp.evaluate(doc, "document.querySelector('.cl-conv-user__field')?.value ?? 'there is no field'"))}`);
    await cdp.evaluate(doc, "document.querySelector('.cl-conv-user__field').select()");
    await cdp.send("Input.insertText", { text: ANEW }, doc);
    await picture(ctx, "chat-edit");
    await press("Send, in the message", ".cl-conv-user__send");
    await shows(`ACCEPTANCE-REPLY-OK ${ANEW}`);
    await shows("2 / 2");
    const second = (await chats()).find((s) => s.chat?.version?.root === first) ?? fail("the engine has no second version of the chat");
    if (!existsSync(join(folder(second.id), "list.txt"))) fail("the second version's folder doesn't hold the chat's file");
    await picture(ctx, "chat-versions");
    done.push("its message written anew was answered and says 2 / 2, with a copy of the folder");

    const rows = (await seen(`[...document.querySelectorAll('[data-session]')].map((e) => e.dataset.session).filter((s) => s === ${JSON.stringify(first)} || s === ${JSON.stringify(second.id)}).join(' ')`)).map((x) => x.says);
    if (rows.join(" ").split(" ").length !== 1) fail(`the sidebar's rows for the chat: ${rows.join(" | ")}`);
    await press("the arrow to the version before", ".cl-conv-user__versions button:first-of-type");
    await shows("1 / 2");
    await shows(`ACCEPTANCE-REPLY-OK ${FIRST}`);
    done.push("the arrow went back to the first version, and the sidebar has one row for both");

    const gone = await rpc.request<{ applied: boolean; card?: string }>("session.delete", { id: first, confirm: true });
    if (gone.card !== undefined) await ctx.approveCard(gone.card);
    await until("both versions gone with their folders", 60_000, async () => ((await chats()).some((s) => s.id === first || s.id === second.id) || existsSync(folder(first!)) || existsSync(folder(second.id)) ? undefined : true));
    first = undefined;
    done.push("one delete took both versions and their folders");
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    // (Its card too: one left open lies over the window in the rows after.)
    if (first !== undefined) await rpc.request<{ card?: string }>("session.delete", { id: first, confirm: true }).then((d) => (d.card === undefined ? undefined : ctx.approveCard(d.card))).catch(() => undefined);
    await press("the switch back to code", ".cl-sidebar__switch-option[aria-label^=Code]").catch(() => undefined);
    await toSessionTab(ctx).catch(() => undefined);
  }
}
