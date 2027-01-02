import { t, usage } from "./words";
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
  usage(`moss account delete            ${t("cli.delete.accountHelp")}`),
  `       moss session delete <session>  ${t("cli.delete.sessionHelp")}`,
  `       moss bot delete <name|id>      ${t("cli.delete.botHelp")}`,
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
const inWords = (b: BotNamed): string => t(b.archived ? "cli.delete.namedArchived" : "cli.delete.named", { name: b.name, id: b.id });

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
    return { bot: byId, ...(others.length > 0 ? { also: t("cli.delete.notMeant", { bots: others.map(inWords).join(", ") }) } : {}) };
  }
  if (named.length === 1) return { bot: named[0]! };
  if (named.length > 1) return t("cli.delete.sameName", { count: named.length, name: plain(wanted), ids: named.map((b) => (b.archived ? t("cli.delete.idArchived", { id: b.id }) : b.id)).join("; ") });
  return `${t("cli.delete.noBot", { name: plain(wanted).slice(0, 80) })}${bots.length > 0 ? t("cli.delete.botsHere", { bots: bots.slice(0, 20).map(inWords).join(", ") }) : ""}`;
}

function planOf(argv: readonly string[]): Plan | string {
  const [area, verb, id] = argv;
  if (verb !== "delete" || argv.length !== (area === "account" ? 2 : 3)) return DELETE_USAGE;
  if (area === "account") {
    return {
      method: "account.delete", params: {}, what: t("cli.delete.account"),
      goes: t("cli.delete.accountGoes"),
      stays: t("cli.delete.accountStays"),
    };
  }
  if ((area === "session" || area === "bot") && (id === undefined || id === "")) return DELETE_USAGE;
  if (area === "session") {
    return {
      method: "session.delete", params: { id }, what: t("cli.delete.session", { id: id! }),
      goes: t("cli.delete.sessionGoes"),
      stays: t("cli.delete.sessionStays"),
    };
  }
  if (area === "bot") {
    return {
      method: "bot.delete", params: { id }, what: t("cli.delete.bot", { bot: id! }),
      goes: t("cli.delete.botGoes"),
      stays: t("cli.delete.botStays"),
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
    env.err(t("cli.delete.terminal", { word: DELETE_WORD }));
    return 1;
  }
  if (plan.method === "bot.delete") {
    let found: ReturnType<typeof botNamed>;
    try { found = botNamed(await botsHere(env.request), plan.params.id as string); }
    catch (err) { env.err(failureText(err)); return 1; }
    if (typeof found === "string") { env.err(found); return 1; }
    plan.params = { id: found.bot.id };
    plan.what = t("cli.delete.bot", { bot: inWords(found.bot) });
    if (found.also !== undefined) plan.also = found.also;
  }
  env.out(t("cli.delete.warn", { what: plan.what }));
  if (plan.also !== undefined) env.out(plan.also);
  env.out(t("cli.delete.goes", { goes: plan.goes }));
  env.out(t("cli.delete.stays", { stays: plan.stays }));
  env.out(t("cli.delete.type", { word: DELETE_WORD }));
  if ((await env.readLine())?.trim() !== DELETE_WORD) {
    env.out(t("cli.delete.none"));
    return 1;
  }
  try {
    const r = (await env.request(plan.method, { ...plan.params, confirm: true, ...(plan.method === "account.delete" ? { typed: DELETE_WORD } : {}) })) as { applied?: boolean; pending?: string[]; later?: string[] };
    if (r.applied !== true) { env.err(t("cli.delete.unconfirmed")); return 1; }
    const pending = r.pending ?? [];
    for (const c of r.later ?? []) env.out(t("cli.delete.later", { name: c }));
    env.out(pending.length > 0 ? t("cli.delete.pending", { names: pending.join(", ") }) : t("cli.delete.done"));
    return 0;
  } catch (err) {
    // What isn't an id at all is refused by its form alone, before the engine looks for it.
    env.err(err instanceof Error && err.message === "invalid params for session.delete" ? t("cli.delete.noSession", { id: plain(String(plan.params.id)).slice(0, 80) }) : err instanceof Error ? err.message : t("cli.delete.failed"));
    return 1;
  }
}
