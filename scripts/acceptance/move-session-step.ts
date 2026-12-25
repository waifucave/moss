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
import { PAGE_THERE_STEP } from "./page-there-step";
import { PROJECT_SESSIONS_STEP } from "./project-sessions-step";

export const MOVE_SESSION_STEP = "move: a coding session on Alpha goes to Beta with its uncommitted work; with Alpha's engine stopped it works on on Beta and knows what was said on Alpha; Alpha back on, its copy has what was said on Beta, and a message sent from Alpha is answered on Beta; one started from Alpha on Beta works on there with Alpha off too";
/** With the rows of a project's sessions on both (project-sessions-step.ts) and of a connector's page (page-there-step.ts), which need the same pair. */
export const MOVE_SESSION_STEPS = [MOVE_SESSION_STEP, PROJECT_SESSIONS_STEP, PAGE_THERE_STEP] as const;

export type MoveWho = "Alpha" | "Beta";
export interface MoveSessionDeps {
  request<T>(who: MoveWho, method: string, params: unknown, ms?: number): Promise<T>;
  /** Each engine's user's home folder. */
  home(who: MoveWho): string;
  git(dir: string, ...args: string[]): string;
  /** Every request the run's provider got so far, as text, oldest first. */
  sent(): { said: string; whole: string; /** Which of MOSS's own small jobs asked (own-jobs.ts); none for a turn. */ job?: string }[];
  /** Beta given the plugins and the provider Alpha has, and started again on them. */
  prepareBeta(): Promise<void>;
  stopAlpha(): Promise<void>;
  /** Alpha's engine on its home again, the run connected to it, and Beta online on it. */
  startAlpha(): Promise<void>;
  /** The yes to a card waiting on that environment, if one is that `match` picks. */
  approve(who: MoveWho, match: (card: { id: string; kind: string; session?: string; pluginId?: string }) => boolean): Promise<true | undefined>;
  until<T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined, everyMs?: number): Promise<T>;
  fail(detail: string): never;
}

type View = { status: string; computer: string; root?: string; title?: string; model?: string; level?: string };
type Named = { n: number; path: string };
const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
export const ON_ALPHA = "ACCEPTANCE-TAG-MOVE-ON-ALPHA";
export const ON_BETA = "ACCEPTANCE-TAG-MOVE-ON-BETA";
export const STARTED = "ACCEPTANCE-TAG-STARTED-FROM-ALPHA";
export const STARTED_ON = "ACCEPTANCE-TAG-STARTED-GOES-ON";
/** The provider holds this turn until it is stopped. */
export const HELD = "ACCEPTANCE-SLOW-MOVED";
export const FROM_ALPHA = "ACCEPTANCE-TAG-MOVE-FROM-ALPHA";

export async function moveSessionStep(d: MoveSessionDeps): Promise<string> {
  await d.prepareBeta();
  const view = async (who: MoveWho, id: string) => (await d.request<{ session: View }>(who, "session.get", { id }).catch(() => undefined))?.session;
  /** Sends the words through `through`'s engine and waits for the turn that answers them to end on `on`. */
  const turn = async (through: MoveWho, on: MoveWho, id: string, text: string, more: { images?: Named[]; files?: Named[] } = {}) => {
    await d.request(through, "session.send", { id, message: { text, clientMessageId: crypto.randomUUID(), ...more } }, 60_000);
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
  // Named in the conversation, and not taken along.
  const left = join(d.home("Alpha"), "left-behind.txt");
  writeFileSync(left, "stayed on Alpha");
  await turn("Alpha", "Alpha", id, `${ON_ALPHA} (see ${left})`);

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

  // What stayed behind is found from Beta, where it lies; what went along, where it is now.
  const found = (path: string) => d.request<{ exists?: boolean; size?: number; why?: string }>("Beta", "session.replyFileOpen", { id, path, action: "stat" }, 60_000);
  const seenLeft = await found(left);
  if (seenLeft.exists !== true || seenLeft.size !== "stayed on Alpha".length) d.fail(`from Beta, the file that stayed on Alpha reads ${JSON.stringify(seenLeft)}`);

  // Another, started from Alpha on Beta: Beta's from its start.
  mkdirSync(join(d.home("Beta"), "started-row"), { recursive: true });
  const far = (await d.request<{ session: string }>("Alpha", "agent.start", { backend: "moss-code", computer: "Beta", root: "home/Beta/started-row", prompt: STARTED }, 120_000)).session;
  await d.until("the first message of the one started on Beta", 120_000, () => d.sent().find((r) => r.said.includes(STARTED)));
  await d.until("that turn ended on Beta", 120_000, async () => ((await view("Beta", far))?.status === "idle" ? true : undefined));

  await d.stopAlpha();
  let asked: { said: string; whole: string };
  try {
    asked = await turn("Beta", "Beta", id, ON_BETA);
    const off = await found(left);
    if (off.why !== "Alpha can't be reached now, and left-behind.txt is there. Try again when it is back.") d.fail(`with Alpha off, the file that stayed there reads ${JSON.stringify(off)}`);
    if (!(await turn("Beta", "Beta", far, STARTED_ON)).whole.includes(STARTED)) d.fail("with Alpha off, the one started on Beta was asked without what was said in it before");
  } finally {
    await d.startAlpha();
  }
  if (!asked.whole.includes(ON_ALPHA)) d.fail("with Alpha off, its agent on Beta was asked without what was said on Alpha");

  let seen = "nothing";
  const copy = await d.until("Alpha's copy to have what was said on Beta", 120_000, async () => {
    const v = await view("Alpha", id);
    const h = await d.request<{ events: unknown[] }>("Alpha", "session.history", { id, limit: 200 }).catch(() => undefined);
    seen = `on ${v?.computer ?? "no environment"}, ${v?.status ?? "no status"}, ${h?.events.length ?? "no"} events`;
    return v?.computer === "Beta" && v.status === "idle" && h !== undefined && JSON.stringify(h.events).includes(ON_BETA) ? v : undefined;
  }, 1_000).catch((e: unknown) => d.fail(`${e instanceof Error ? e.message : String(e)} (Alpha says: ${seen})`));
  await d.until("Alpha's copy of the one started on Beta to have what was said there", 120_000, async () => {
    const h = await d.request<{ events: unknown[] }>("Alpha", "session.history", { id: far, limit: 200 }).catch(() => undefined);
    return (await view("Alpha", far))?.computer === "Beta" && h !== undefined && JSON.stringify(h.events).includes(STARTED_ON) ? true : undefined;
  }, 1_000);
  // Delivered on Beta since the move: Alpha's Outputs panel and its library have it.
  const outputs = join(d.home("Beta"), ".moss", "outputs", id);
  mkdirSync(outputs, { recursive: true });
  writeFileSync(join(outputs, "made-on-beta.md"), "# Made on Beta");
  const listed = await d.request<{ items: { name: string }[]; away?: string }>("Alpha", "session.outputs", { id }, 60_000);
  if (listed.away !== undefined || !listed.items.some((f) => f.name === "made-on-beta.md")) d.fail(`Alpha's Outputs of the session on Beta: ${JSON.stringify(listed)}`);
  await d.until("Alpha's library to have what was made on Beta", 90_000, async () => {
    const l = await d.request<{ items: { name: string; computer: string; session: string }[] }>("Alpha", "library.list", { query: "made-on-beta" }, 60_000);
    return l.items.some((f) => f.name === "made-on-beta.md" && f.computer === "Beta" && f.session === id) ? true : undefined;
  }, 1_000);

  // Typed on Alpha with a picture and a file, both answered on Beta by an agent that is told where they lie there.
  const picture = await d.request<{ path: string }>("Alpha", "session.stageImage", { id, mediaType: "image/png", dataBase64: DOT }, 60_000);
  const file = await d.request<{ path?: string }>("Alpha", "session.putFile", { id, name: "plan.txt", dataBase64: Buffer.from("the plan").toString("base64"), last: true }, 60_000);
  if (file.path === undefined) d.fail("the file sent from Alpha has no place on Beta");
  const last = await turn("Alpha", "Beta", id, `${FROM_ALPHA} [Image #1] [File #1]`, { images: [{ n: 1, path: picture.path }], files: [{ n: 1, path: file.path }] });
  if (!last.whole.includes(ON_BETA)) d.fail("the message sent from Alpha was answered without what was said on Beta");
  for (const [what, holds] of [["Image", DOT], ["File", Buffer.from("the plan").toString("base64")]] as const) {
    const at = new RegExp(`\\[${what} #1: ([^\\]]+)\\]`).exec(last.said)?.[1];
    if (at === undefined || !at.startsWith(d.home("Beta")) || !existsSync(at) || readFileSync(at).toString("base64") !== holds) d.fail(`the agent on Beta was told the ${what.toLowerCase()} is at ${at ?? "no place"}, where it isn't`);
  }
  // Used from Alpha: a stop ends the turn on Beta; its name, model and level are set there and shown on both.
  await d.request("Alpha", "session.send", { id, message: { text: HELD, clientMessageId: crypto.randomUUID() } }, 60_000);
  await d.until("the held turn at the provider", 120_000, () => d.sent().find((r) => r.said.includes(HELD)));
  await d.request("Alpha", "session.interrupt", { id }, 60_000);
  await d.until("the turn stopped from Alpha to end on Beta", 60_000, async () => ((await view("Beta", id))?.status === "idle" ? true : undefined));
  const set = { title: "Named on Alpha", model: "anthropic/claude-sonnet-5-5", level: "ask-risky" };
  await d.request("Alpha", "session.organize", { id, edit: { title: set.title } });
  await d.request("Alpha", "session.setModel", { id, model: set.model }, 60_000);
  await d.request("Alpha", "session.setLevel", { id, level: set.level }, 60_000);
  let shown = "";
  await d.until("the name, model and level on both", 60_000, async () => {
    const both = await Promise.all((["Alpha", "Beta"] as const).map(async (who) => { const v = await view(who, id); return JSON.stringify({ title: v?.title, model: v?.model, level: v?.level }); }));
    shown = both.join(" and ");
    return both.every((v) => v === JSON.stringify(set)) ? true : undefined;
  }).catch((e: unknown) => d.fail(`${e instanceof Error ? e.message : String(e)} (they show ${shown})`));
  return `on Beta at ${done.root} with its changed and its new file, Alpha's folder as it was; with Alpha's engine stopped the agent on Beta was asked with the conversation from Alpha; Alpha back on, it says the session is on ${copy.computer} and holds what was said there, and a message sent from Alpha, with a picture and a file, was answered on Beta, where both lie; stopped, named and set from Alpha; one started from Alpha on Beta worked on there with Alpha off, and Alpha has what was said; a file that stayed on Alpha was found from Beta, and with Alpha off Beta said where it is; what was made on Beta showed in Alpha's Outputs and library`;
}
