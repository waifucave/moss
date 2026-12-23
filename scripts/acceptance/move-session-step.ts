// Moving a coding session to another environment, on the two real engines of the `computers` unit joined by the real link
// (packages/core/src/agents/moves.ts): a session of MOSS's own agent on Alpha, with work in its folder that isn't committed, goes
// to Beta; Alpha's engine is stopped, and the session works on there, knowing what was said on Alpha. Alpha back on, its copy has
// what was said on Beta, and a message sent from Alpha is answered on Beta.
//
// It runs before the unit's key rows: it needs the pair, and gives Beta the plugins and the provider as the first of them does.
// The body takes the run's doors as `MoveSessionDeps`; run.ts supplies them. What it proves about the conversation is read from
// what the provider was sent, never from what a view says.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const MOVE_SESSION_STEP = "move: a coding session on Alpha goes to Beta with its uncommitted work; with Alpha's engine stopped it works on on Beta and knows what was said on Alpha; Alpha back on, its copy has what was said on Beta, and a message sent from Alpha is answered on Beta";
export const MOVE_SESSION_STEPS = [MOVE_SESSION_STEP] as const;

export type MoveWho = "Alpha" | "Beta";
export interface MoveSessionDeps {
  request<T>(who: MoveWho, method: string, params: unknown, ms?: number): Promise<T>;
  /** Each engine's user's home folder. */
  home(who: MoveWho): string;
  git(dir: string, ...args: string[]): string;
  /** Every request the run's provider got so far, as text, oldest first. */
  sent(): { said: string; whole: string }[];
  /** Beta given the plugins and the provider Alpha has, and started again on them. */
  prepareBeta(): Promise<void>;
  stopAlpha(): Promise<void>;
  /** Alpha's engine on its home again, the run connected to it, and Beta online on it. */
  startAlpha(): Promise<void>;
  until<T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined, everyMs?: number): Promise<T>;
  fail(detail: string): never;
}

type View = { status: string; computer: string; root?: string };
export const ON_ALPHA = "ACCEPTANCE-TAG-MOVE-ON-ALPHA";
export const ON_BETA = "ACCEPTANCE-TAG-MOVE-ON-BETA";
export const FROM_ALPHA = "ACCEPTANCE-TAG-MOVE-FROM-ALPHA";

export async function moveSessionStep(d: MoveSessionDeps): Promise<string> {
  await d.prepareBeta();
  const view = async (who: MoveWho, id: string) => (await d.request<{ session: View }>(who, "session.get", { id }).catch(() => undefined))?.session;
  /** Sends the words through `through`'s engine and waits for the turn that answers them to end on `on`. */
  const turn = async (through: MoveWho, on: MoveWho, id: string, text: string) => {
    await d.request(through, "session.send", { id, message: { text, clientMessageId: crypto.randomUUID() } }, 60_000);
    const asked = await d.until(`the provider asked with "${text}"`, 120_000, () => d.sent().find((r) => r.said.includes(text)));
    await d.until(`that turn ended on ${on}`, 120_000, async () => ((await view(on, id))?.status === "idle" ? true : undefined));
    return asked;
  };

  // A repository of its own, with a change and a new file that aren't committed.
  const folder = join(d.home("Alpha"), "move-row");
  const put = (f: string, t: string) => { mkdirSync(dirname(join(folder, f)), { recursive: true }); writeFileSync(join(folder, f), t); };
  put("kept.txt", "committed\n");
  d.git(folder, "init", "-q", "-b", "main");
  d.git(folder, "add", ".");
  d.git(folder, "commit", "-q", "-m", "first");
  put("kept.txt", "changed on Alpha\n");
  put("sub/new.txt", "new on Alpha\n");
  const id = (await d.request<{ session: string }>("Alpha", "agent.start", { backend: "moss-code", computer: "Alpha", root: "home/Alpha/move-row" }, 60_000)).session;
  await turn("Alpha", "Alpha", id, ON_ALPHA);

  await d.request("Alpha", "session.move", { id, computer: "Beta", ask: false }, 60_000);
  const at = async (...states: string[]) => d.until(`the move ${states.join(" or ")}`, 180_000, async () => {
    const s = await d.request<{ state: string; why?: string; place?: string; root?: string } | null>("Alpha", "session.moveStatus", { id });
    if (s !== null && ["failed", "stopped", "waiting"].includes(s.state)) d.fail(`the move is ${s.state}: ${s.why ?? "no reason given"}`);
    return s !== null && states.includes(s.state) ? s : undefined;
  });
  const ready = await at("ready");
  if (ready.place !== "home/Beta/MOSS/move-row") d.fail(`the page is told it goes to ${ready.place}`);
  await d.request("Alpha", "session.moveGo", { id, take: [] }, 60_000);
  const done = await at("done");
  const there = join(d.home("Beta"), "MOSS", "move-row");
  const lies = (f: string) => (existsSync(join(there, f)) ? readFileSync(join(there, f), "utf8") : "nothing");
  if (lies("kept.txt") !== "changed on Alpha\n" || lies("sub/new.txt") !== "new on Alpha\n") d.fail(`on Beta's disk: kept.txt holds ${JSON.stringify(lies("kept.txt"))}, sub/new.txt ${JSON.stringify(lies("sub/new.txt"))}`);
  if (readFileSync(join(folder, "kept.txt"), "utf8") !== "changed on Alpha\n") d.fail("Alpha's own folder was changed");
  // Its agent hears where things lie now, on Beta.
  await d.until("its agent told on Beta", 120_000, () => d.sent().find((r) => r.said.includes("This session moved from Alpha to Beta")));
  await d.until("that turn ended on Beta", 120_000, async () => ((await view("Beta", id))?.status === "idle" ? true : undefined));

  await d.stopAlpha();
  let asked: { whole: string };
  try {
    asked = await turn("Beta", "Beta", id, ON_BETA);
  } finally {
    await d.startAlpha();
  }
  if (!asked.whole.includes(ON_ALPHA)) d.fail("with Alpha off, its agent on Beta was asked without what was said on Alpha");

  const copy = await d.until("Alpha's copy to have what was said on Beta", 120_000, async () => {
    const v = await view("Alpha", id);
    const h = await d.request<{ events: unknown[] }>("Alpha", "session.history", { id, limit: 200 }).catch(() => undefined);
    return v?.computer === "Beta" && h !== undefined && JSON.stringify(h.events).includes(ON_BETA) ? v : undefined;
  }, 1_000);
  const last = await turn("Alpha", "Beta", id, FROM_ALPHA);
  if (!last.whole.includes(ON_BETA)) d.fail("the message sent from Alpha was answered without what was said on Beta");
  return `on Beta at ${done.root} with its changed and its new file, Alpha's folder as it was; with Alpha's engine stopped the agent on Beta was asked with the conversation from Alpha; Alpha back on, it says the session is on ${copy.computer} and holds what was said there, and a message sent from Alpha was answered on Beta`;
}
