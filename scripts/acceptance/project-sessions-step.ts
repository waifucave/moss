// A project's sessions on two environments, on the two real engines of the `computers` unit joined by the real link
// (packages/core/src/projects/service.ts): a project on Alpha with a session there, and one the person started on Beta. That one goes into
// the project from Beta and stays what and where it is; the person's words to every session reach both as their own message; the main agent
// hears both in a line; and taken out again from Alpha, it goes on by itself.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ERR } from "../../packages/protocol/src/index";
import { RpcError } from "./client";
import type { MoveSessionDeps, MoveWho } from "./move-session-step";

export const PROJECT_SESSIONS_STEP = "projects: a session on Beta goes into a project on Alpha and keeps its folder, level, model and conversation; the person's words to every session of the project are answered on both; the main agent hears both; taken out from Alpha it is on its own again";
export const PROJECT_WORDS = "ACCEPTANCE-TAG-TELL-EVERY-SESSION";
const IN_PROJECT = "ACCEPTANCE-TAG-PROJECT-ON-ALPHA";
const ON_BETA = "ACCEPTANCE-TAG-PROJECT-ON-BETA";
/** What the main agent is told of the person's words, which it quotes: its own requests are no member's. */
const TOLD_LEAD = "The person wrote to every session of this project themselves";
const TO_LEAD = "ACCEPTANCE-TAG-PROJECT-LEAD";

type View = { id: string; status: string; computer: string; root?: string; title?: string; model?: string; level?: string; project?: { id: string } };

export async function projectSessionsStep(d: MoveSessionDeps): Promise<string> {
  await d.prepareBeta();
  const view = async (who: MoveWho, id: string) => (await d.request<{ session: View }>(who, "session.get", { id }).catch(() => undefined))?.session;
  const start = async (who: MoveWho, folder: string, prompt: string) => {
    mkdirSync(join(d.home(who), folder), { recursive: true });
    // The row before started its engine again: it says that its agents aren't up yet until they are.
    await d.until(`the agents of ${who} to run`, 120_000, async () => {
      try { await d.request(who, "agent.backends", {}); return true; } catch (err) { if (err instanceof RpcError && err.code === ERR.RETRY) return undefined; throw err; }
    });
    const id = (await d.request<{ session: string }>(who, "agent.start", { backend: "moss-code", computer: who, root: `home/${who}/${folder}`, prompt }, 120_000)).session;
    await d.until(`the provider asked with "${prompt}"`, 120_000, () => d.sent().find((r) => r.said.includes(prompt)));
    await rested(who, id);
    return id;
  };
  const rested = (who: MoveWho, id: string) => d.until(`the turn of ${id} on ${who} to end`, 120_000, async () => ((await view(who, id))?.status === "idle" ? true : undefined));
  const from = async (who: MoveWho, id: string, text: string) => {
    const { events } = await d.request<{ events: { type: string; from?: string; text?: string }[] }>(who, "session.history", { id, limit: 200 });
    return JSON.stringify(events).split(text).length - 1;
  };

  mkdirSync(join(d.home("Alpha"), "project-row"), { recursive: true });
  const { project } = await d.request<{ project: string }>("Alpha", "projects.create", { name: "Harbour", goal: "Draw the harbour", backend: "moss-code", computer: "Alpha", root: "home/Alpha/project-row" }, 120_000);
  const near = await start("Alpha", "project-near", IN_PROJECT);
  const far = await start("Beta", "project-far", ON_BETA);
  await d.until("the project listed on Beta", 60_000, async () => ((await d.request<{ projects: { id: string }[] }>("Beta", "projects.list", {})).projects.some((p) => p.id === project) ? true : undefined));

  const was = await view("Beta", far);
  const into = (who: MoveWho, session: string, to: string | null) => d.request(who, "projects.moveSession", { session, project: to }, 60_000);
  await into("Alpha", near, project);
  await into("Beta", far, project);
  // (A session that has no name yet is given one by itself, at any moment.)
  const kept = (v: View | undefined) => JSON.stringify({ computer: v?.computer, root: v?.root, model: v?.model, level: v?.level, ...(was?.title === undefined ? {} : { title: v?.title }) });
  const now = await view("Beta", far);
  if (now?.project?.id !== project) d.fail(`on Beta the session is in ${now?.project?.id ?? "no project"}`);
  if (kept(now) !== kept(was)) d.fail(`it was ${kept(was)} and is ${kept(now)}`);
  // Both environments say the same of it: Alpha, which has the project, and Beta, which asks Alpha for it and counts it in its own list.
  const both = JSON.stringify([near, far].sort());
  for (const who of ["Alpha", "Beta"] as const) {
    await d.until(`both sessions in the project on ${who}`, 30_000, async () => (JSON.stringify((await d.request<{ sessions: View[] }>(who, "projects.get", { id: project })).sessions.map((s) => s.id).sort()) === both ? true : undefined));
    await d.until(`the project counted with both on ${who}`, 30_000, async () => ((await d.request<{ projects: { id: string; state?: { sessions: number } }[] }>(who, "projects.list", {})).projects.find((p) => p.id === project)?.state?.sessions === 2 ? true : undefined));
  }

  const told = await d.request<{ told: number; missed: unknown[] }>("Beta", "projects.tell", { id: project, text: PROJECT_WORDS, clientMessageId: crypto.randomUUID() }, 60_000);
  if (told.told !== 2 || told.missed.length > 0) d.fail(`told: ${JSON.stringify(told)}`);
  for (const [who, id, begun] of [["Alpha", near, IN_PROJECT], ["Beta", far, ON_BETA]] as const) {
    // The one that carries what this session was first asked: each has its own turn on it, with its own conversation.
    await d.until(`${who}'s session asked with the person's words`, 120_000, () => d.sent().find((r) => r.job === undefined && r.said.includes(PROJECT_WORDS) && !r.said.includes(TOLD_LEAD) && r.whole.includes(begun)));
    await rested(who, id);
    const times = await from(who, id, PROJECT_WORDS);
    if (times < 1) d.fail(`${who}'s session doesn't show the person's words`);
  }
  // The main agent has it in its next turn, one line for each: the one that starts on a session's report, or this one.
  await rested("Alpha", project);
  await d.request("Alpha", "session.send", { id: project, message: { text: TO_LEAD, clientMessageId: crypto.randomUUID() } }, 60_000);
  const lead = await d.until("the main agent asked", 120_000, () => d.sent().find((r) => r.job === undefined && r.said.includes(TO_LEAD)));
  for (const words of [`(${far})`, "The person put a session into this project", `${TOLD_LEAD} (2 got it)`]) if (!lead.whole.includes(words)) d.fail(`the main agent wasn't told "${words}"`);

  await into("Alpha", far, null);
  const out = await view("Beta", far);
  if (out?.project !== undefined || kept(out) !== kept(was)) d.fail(`taken out, on Beta it is in ${out?.project?.id ?? "no project"} and ${kept(out)}`);
  return `the session on Beta joined from there and stayed ${kept(was)}; both sessions were asked with the person's words, each with its own conversation; the main agent was told of both; taken out from Alpha, Beta has it in no project`;
}
