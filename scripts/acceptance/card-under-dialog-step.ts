// What waits in a coding session while a window lies over MOSS Code's window, in the real app with the real engine: the line that says so, the press that
// leads there, the answer, and the window back with what was typed in it. Every press is a trusted click, the permission's in the app's own sealed frame.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Cdp } from "./cdp";
import type { MossClient } from "./client";
import { fail, sleep, treeDocs, until } from "./example-steps";

export const CARD_UNDER_DIALOG_STEP = "what waits under a window over the window: with Settings open and words in its search a session's question comes, one line over Settings says so, a press leads to the question, it is answered, and Settings is back with the words; the same for a session's permission request with a new project half filled in";

interface Card { id: string; kind: string; session?: string }
interface At { doc: string; x: number; y: number }
export interface UnderDialogCtx {
  cdp: Cdp;
  rpc: MossClient;
  home?: string;
  appLog(): string;
  setMainFront?(front: boolean): void;
  startSession(): Promise<string>;
  /** The session's tab in the window, by its row in the sidebar. */
  show(session: string): Promise<void>;
}

const LINE = "[data-over-waits]";
const row = (id: string) => `.cl-sidebar [data-session=${JSON.stringify(id)}]`;

export async function cardUnderDialogStep(ctx: UnderDialogCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  const sessions: string[] = [];
  const read = async <T>(js: string): Promise<{ doc: string; value: T } | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const value = await cdp.evaluate(d.session, js).catch(() => undefined) as T | null | undefined | false;
      if (value !== undefined && value !== null && value !== false) return { doc: d.session, value };
    }
    return undefined;
  };
  const find = async (selector: string, text?: string): Promise<At | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { doc: d.session, ...c };
    }
    return undefined;
  };
  /** What the window shows, for a failure. */
  const seen = async (): Promise<string> => {
    const w = await read<string>(`document.querySelector(".cl-window") && JSON.stringify({
      line: document.querySelector(${JSON.stringify(LINE)})?.textContent ?? null,
      over: [...document.querySelectorAll(".cl-window__dialog, .cl-over-ground")].map((e) => e.className + (e.hidden ? " aside" : " open")),
      current: [...document.querySelectorAll(".cl-sidebar [aria-current]")].map((e) => e.textContent.trim().slice(0, 40)),
      question: document.querySelector(".cl-conv-question")?.dataset.state ?? null,
      typed: [...document.querySelectorAll(".cl-window__dialog input, .cl-over-ground input, .cl-over-ground textarea")].map((e) => e.value), at: document.activeElement?.id || document.activeElement?.className })`);
    const waiting = (await rpc.request<{ sessions: { id: string; needsYou?: unknown }[] }>("session.list", {}).catch(() => ({ sessions: [] }))).sessions.filter((s) => s.needsYou !== undefined).map((s) => `${s.id} ${JSON.stringify(s.needsYou)}`);
    return `the window: ${w?.value ?? "no shell"}; waiting: ${waiting.join(", ") || "none"}; ${ctx.appLog().split("\n").filter((l) => /card: |sealed: |router: /.test(l)).slice(-5).join(" | ")}`;
  };
  const press = async (what: string, selector: string, text?: string): Promise<string> => {
    // A person presses what stands still: a window that is still filling grows, and what was measured a moment before is somewhere else then.
    let last: At | undefined;
    const at = await until(`${what}, standing still`, 30_000, async () => {
      const now = await find(selector, text), was = last;
      last = now;
      if (now === undefined || was?.doc !== now.doc || Math.abs(was.x - now.x) >= 1 || Math.abs(was.y - now.y) >= 1) { await sleep(300); return undefined; }
      return now;
    }, seen);
    await cdp.click(at.doc, at.x, at.y);
    return at.doc;
  };
  const type = async (what: string, selector: string, words: string): Promise<void> => {
    const doc = await press(what, selector);
    await cdp.send("Input.insertText", { text: words }, doc);
    // The very field, to be known again: one drawn anew with the same words is not what was left.
    await until(`${what} with what was typed`, 10_000, () => read<boolean>(`(() => { const f = document.querySelector(${JSON.stringify(selector)}); if (f?.value !== ${JSON.stringify(words)}) return false; f.__left = true; return true; })()`), seen);
  };
  const back = (what: string, selector: string, words: string) => until(what, 30_000, () => read<boolean>(`(() => { const f = document.querySelector(${JSON.stringify(selector)}); return f !== null && f.__left === true && f.value === ${JSON.stringify(words)} && f.getClientRects().length > 0; })()`), seen);
  const rests = async (session: string): Promise<void> => {
    let n = 0;
    await until(`${session} at rest`, 90_000, async () => { n = (await rpc.request<{ session: { status?: string } }>("session.get", { id: session })).session.status === "idle" ? n + 1 : 0; return n >= 3 ? true : undefined; }, seen);
  };
  const send = (session: string, text: string) => rpc.request("session.send", { id: session, message: { text, clientMessageId: randomUUID() } }, 30_000);
  const cards = async (session: string): Promise<Card[]> => (await rpc.request<{ cards: Card[] }>("card.list", {})).cards.filter((c) => c.session === session);
  /** The line names what waits, stands over the open window, and its press puts that window aside with the session shown. */
  const follow = async (session: string, ground: string): Promise<void> => {
    await until("the line over the open window", 60_000, () => read<boolean>(`(() => { const l = document.querySelector(${JSON.stringify(`${ground}:not([hidden]) ${LINE}`)}); return l !== null && /need(s)? you/.test(l.textContent) && l.getClientRects().length > 0; })()`), seen);
    await press("the line", LINE);
    await until("the window aside and the session shown", 20_000, () => read<boolean>(`document.querySelector(${JSON.stringify(ground)})?.hidden === true && document.querySelector(${JSON.stringify(`${row(session)}[aria-current], ${row(session)} [aria-current]`)}) !== null`), seen);
  };

  try {
    const home = ctx.home ?? fail("this run gives no home");
    // The line leads to what has waited longest: a session a row before this one left waiting is ended first, and named in the report.
    const waiting = async () => (await rpc.request<{ sessions: { id: string; kind?: string; needsYou?: { cards: number; questions: number } }[] }>("session.list", {})).sessions
      .filter((s) => (s.kind === "coding" || s.kind === "agent") && (s.needsYou?.cards ?? 0) + (s.needsYou?.questions ?? 0) > 0).map((s) => s.id);
    const left = await waiting();
    for (const id of left) await rpc.request("session.stop", { id });
    if (left.length > 0) {
      await until("no session of an earlier row waiting", 30_000, async () => ((await waiting()).length === 0 ? true : undefined), seen);
      done.push(`(ended first, left waiting by an earlier row: ${left.join(", ")})`);
    }
    for (let i = 0; i < 2; i++) sessions.push(await ctx.startSession());
    const [here, asks] = sessions as [string, string];
    for (const id of sessions) await rests(id);
    await rpc.request("session.setLevel", { id: asks, level: "ask" });
    ctx.setMainFront?.(true);
    await ctx.show(here);

    // 1. Settings, with words in its search; the other session asks.
    const search = ".cl-window__dialog .cl-settings__nav .cl-settings__search-input", words = "Appear";
    await press("the Settings button", "button[aria-label=Settings]");
    await type("Settings' search", search, words);
    const which = `ACCEPTANCE-UNDER-${randomUUID().slice(0, 6).toUpperCase()}`, choice = "The blue one";
    await send(asks, `ACCEPTANCE-CALL AskUserQuestion ${JSON.stringify({ questions: [{ question: `Which one for ${which}?`, header: "Which", multiSelect: false, options: [{ label: choice, description: "the first" }, { label: "The green one", description: "the second" }] }] })}`);
    // Meanwhile the bell lies under what dims the window, as everything beside it: the app's own, over the window's frame, is away, and the shell's is at its place.
    const floats = async () => {
      const top = (await cdp.documents()).find((d) => d.url === "moss-core://app/");
      return top === undefined ? undefined : String(await cdp.evaluate(top.session, `(() => { const n = document.getElementById("moss-notices"); return n === null || n.hidden ? "none" : getComputedStyle(n).display === "none" ? "away" : n.hasAttribute("data-floating") ? "over the window" : "beside it"; })()`).catch(() => "?"));
    };
    await until("the bell under Settings, dimmed with the window", 60_000, async () => ((await floats()) === "away" ? await read<boolean>(`(() => { const b = document.querySelector(".cl-bell__button"); if (b === null) return false; const r = b.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(".cl-window__dialog") != null; })()`) : undefined), async () => `the app's bell: ${await floats()}; ${await seen()}`);
    await follow(asks, ".cl-window__dialog");
    // Settings stands aside and nothing dims the window, the question still waiting: the app's own bell is back.
    await until("the app's own bell with Settings aside", 20_000, async () => ((await floats()) === "over the window" ? true : undefined), async () => `the app's bell: ${await floats()}; ${await seen()}`);
    await until("the question in its conversation", 30_000, () => read<boolean>(`[...document.querySelectorAll(".cl-conv-question[data-state=pending]")].some((q) => q.textContent.includes(${JSON.stringify(which)}))`), seen);
    await press("an answer", ".cl-conv-question[data-state=pending] .cl-conv-question__option", choice);
    await back("Settings back with the words in its search", search, words);
    if (await read<boolean>(`document.querySelector(${JSON.stringify(`${row(here)}[aria-current], ${row(here)} [aria-current]`)}) !== null`) === undefined) fail(`Settings is back, not over the session it was opened over: ${await seen()}`);
    if (await find(LINE) !== undefined) fail(`the question is answered and the line is still there: ${await seen()}`);
    await rests(asks);
    done.push("a question under Settings was said by the line, a press led to it, and with it answered Settings was back over its session with the words in its search");
    await press("Settings' cross", ".cl-window__dialog .cl-settings__close");
    await until("the app's bell not held away with Settings closed", 20_000, async () => ((await floats()) !== "away" ? true : undefined), async () => `the app's bell: ${await floats()}; ${await seen()}`);
    await until("Settings closed", 10_000, async () => ((await read<boolean>(`document.querySelector(".cl-window") !== null && document.querySelector(".cl-window__dialog") === null`)) !== undefined ? true : undefined), seen);

    // 2. A new project, half filled in; the other session wants to run a command.
    const name = "Harbour lights", goal = "Every lamp on the pier, drawn by night";
    await press("Projects in the sidebar", ".cl-sidebar__action", "Projects");
    await press("New project", "button", "New project");
    await type("the project's name", "#cv-project-name", name);
    await type("the project's goal", "#cv-project-goal", goal);
    const file = `under-${randomUUID().slice(0, 6)}.txt`;
    await send(asks, `ACCEPTANCE-CALLS ${JSON.stringify([{ tool: "Bash", input: { command: `touch ${file}`, description: "Create a file while a project is made" } }])}`);
    const card = await until("the permission request", 90_000, async () => (await cards(asks))[0], seen);
    await follow(asks, ".cl-over-ground");
    const allow = await until("its Allow once in the conversation", 30_000, async (): Promise<At | undefined> => {
      for (const d of await cdp.documents()) {
        if (!d.url.startsWith(`moss-sealed://card/${encodeURIComponent(card.id)}/`) || d.url.includes("/own?")) continue;
        const c = await cdp.centerOf(d.session, ".seal-button[data-kind=approve]:not([data-remember])").catch(() => undefined);
        if (c !== undefined) return { doc: d.session, ...c };
      }
      return undefined;
    }, seen);
    // In sight for a moment first, as it is when a person reads it.
    await sleep(1_500);
    await cdp.click(allow.doc, allow.x, allow.y);
    await until("the command run", 60_000, async () => (existsSync(join(dirname(home), "alpha-code-work", file)) ? true : undefined), seen);
    await back("the new project back with its name", "#cv-project-name", name);
    await back("the new project back with its goal", "#cv-project-goal", goal);
    done.push("a permission request under a new project was said the same way, allowed in its conversation, and the project was back with its name and goal");
    await press("the new project's Cancel", ".cl-over button", "Cancel");
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    ctx.setMainFront?.(false);
    for (const id of sessions) await rpc.request("session.stop", { id }).catch(() => undefined);
  }
}
