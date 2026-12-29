// The person's deletions from their own terminal (the deletion lane): `moss account delete`, `moss session delete <id>`,
// `moss bot delete <name|id>`. Each says what goes and what stays, asks the person to type DELETE, and only then sends the
// engine's method with `confirm: true`. The engine checks the caller too: a terminal inside a bot's or an agent's session
// counts as that session there and is refused, whatever it types.

import { stripVTControlCharacters } from "node:util";
import { failureText, OtherVersion } from "./command-failure";

export type DeleteRequest = (method: string, params: unknown) => Promise<unknown>;

export interface DeleteCliEnv {
  request: DeleteRequest;
  interactive: boolean;
  readLine(): Promise<string | null>;
  out(line: string): void;
  err(line: string): void;
}

export const DELETE_WORD = "DELETE";

export const DELETE_USAGE = [
  "usage: moss account delete            delete your waifucave account (this environment's sign-in and the devices it added go too)",
  "       moss session delete <session>  delete a session or a bot's conversation on this environment",
  "       moss bot delete <name|id>      delete a bot for good (archive it in the app to keep it)",
].join("\n");

interface Plan {
  method: string;
  params: Record<string, unknown>;
  what: string;
  goes: string;
  stays: string;
  /** Said before the question: what else the word given could have meant. */
  also?: string;
}

interface BotNamed { id: string; name: string; archived: boolean }

const plain = (s: string): string => stripVTControlCharacters(s).replace(/\p{Cc}|\p{Bidi_Control}/gu, " ").trim();
const inWords = (b: BotNamed): string => `${b.name} (${b.id}${b.archived ? ", archived" : ""})`;

/** The bots there are to delete, the archived ones too, by the names the lists show. */
async function botsHere(request: DeleteRequest): Promise<BotNamed[]> {
  const rows = (r: unknown, archived: boolean): BotNamed[] => {
    const bots = (r as { bots?: unknown } | null | undefined)?.bots;
    if (!Array.isArray(bots)) throw new OtherVersion();
    return (bots as { id: string; name: string | { en?: string } }[]).map((b) => ({ id: b.id, name: plain(typeof b.name === "string" ? b.name : b.name?.en ?? b.id), archived }));
  };
  const listed = rows(await request("bot.records", {}), false);
  return [...listed, ...rows(await request("bot.archived", {}), true)];
}

/** The one bot `wanted` names, by its id or by its name in any case; else why there is none to delete. */
function botNamed(bots: readonly BotNamed[], wanted: string): { bot: BotNamed; also?: string } | string {
  const word = wanted.trim().toLowerCase();
  const named = bots.filter((b) => b.name.toLowerCase() === word);
  const byId = bots.find((b) => b.id === wanted);
  if (byId !== undefined) {
    const others = named.filter((b) => b.id !== byId.id);
    return { bot: byId, ...(others.length > 0 ? { also: `Not meant: ${others.map(inWords).join(", ")}.` } : {}) };
  }
  if (named.length === 1) return { bot: named[0]! };
  if (named.length > 1) return `${named.length} bots are named ${plain(wanted)}: give the id of the one you mean (${named.map((b) => `${b.id}${b.archived ? ", archived" : ""}`).join("; ")})`;
  return `there is no bot ${plain(wanted).slice(0, 80)} to delete (a bot a plugin brings goes with its plugin)${bots.length > 0 ? `. The bots here: ${bots.slice(0, 20).map(inWords).join(", ")}` : ""}`;
}

function planOf(argv: readonly string[]): Plan | string {
  const [area, verb, id] = argv;
  if (verb !== "delete" || argv.length !== (area === "account" ? 2 : 3)) return DELETE_USAGE;
  if (area === "account") {
    return {
      method: "account.delete", params: {}, what: "your waifucave account",
      goes: "at waifucave: your sign-in, your devices' list, your phones' push addresses, your environments' webhook keys and waiting webhooks, your account's connection records; here: your sign-in and the devices only your account added",
      stays: "your conversations, bots, memory, settings and files, and devices you paired by code; your other environments sign out when they next reach waifucave",
    };
  }
  if ((area === "session" || area === "bot") && (id === undefined || id === "")) return DELETE_USAGE;
  if (area === "session") {
    return {
      method: "session.delete", params: { id }, what: `the session ${id}`,
      goes: "its messages, the files staged for it or sent to it, its outputs, its side chats, the side threads and agents it started, its runtime state and logs",
      stays: "files it wrote in your folders, and what an agent of another maker keeps in its own files; a bot's conversation starts again, empty",
    };
  }
  if (area === "bot") {
    return {
      method: "bot.delete", params: { id }, what: `the bot ${id}`,
      goes: "its instructions and settings, its conversation and side threads, its memory, scratch files, agents' transcripts, routines, your changes to it, and the rules you saved for it",
      stays: "files it wrote in your folders, other bots, and what an agent of another maker keeps in its own files",
    };
  }
  return DELETE_USAGE;
}

export async function runDelete(argv: readonly string[], env: DeleteCliEnv): Promise<number> {
  const plan = planOf(argv);
  if (typeof plan === "string") {
    env.err(plan);
    return 2;
  }
  if (!env.interactive) {
    env.err(`run this in your own terminal: it asks you to type ${DELETE_WORD}`);
    return 1;
  }
  if (plan.method === "bot.delete") {
    let found: ReturnType<typeof botNamed>;
    try { found = botNamed(await botsHere(env.request), plan.params.id as string); }
    catch (err) { env.err(failureText(err)); return 1; }
    if (typeof found === "string") { env.err(found); return 1; }
    plan.params = { id: found.bot.id };
    plan.what = `the bot ${inWords(found.bot)}`;
    if (found.also !== undefined) plan.also = found.also;
  }
  env.out(`This deletes ${plan.what} for good. It can't be undone.`);
  if (plan.also !== undefined) env.out(plan.also);
  env.out(`Deleted: ${plan.goes}.`);
  env.out(`Stays: ${plan.stays}.`);
  env.out(`Type ${DELETE_WORD} to delete, anything else to stop:`);
  if ((await env.readLine())?.trim() !== DELETE_WORD) {
    env.out("Nothing was deleted.");
    return 1;
  }
  try {
    const r = (await env.request(plan.method, { ...plan.params, confirm: true, ...(plan.method === "account.delete" ? { typed: DELETE_WORD } : {}) })) as { applied?: boolean; pending?: string[]; later?: string[] };
    if (r.applied !== true) { env.err("Deletion was not confirmed by MOSS."); return 1; }
    const pending = r.pending ?? [];
    for (const c of r.later ?? []) env.out(`What its agents kept on ${c} is still there: MOSS deletes it once ${c} can be reached.`);
    env.out(pending.length > 0 ? `Deleted. waifucave is still confirming: ${pending.join(", ")}; it keeps trying until each one does.` : "Deleted.");
    return 0;
  } catch (err) {
    // What isn't an id at all is refused by its form alone, before the engine looks for it.
    env.err(err instanceof Error && err.message === "invalid params for session.delete" ? `there is no session ${plain(String(plan.params.id)).slice(0, 80)}` : err instanceof Error ? err.message : "the deletion failed");
    return 1;
  }
}
