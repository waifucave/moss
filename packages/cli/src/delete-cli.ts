import { t, usage } from "./words";
// The person's deletions from their own terminal (the deletion lane): `moss account delete`, `moss session delete <id>`,
// `moss bot delete <id>`. Each says what goes and what stays, asks the person to type DELETE, and only then sends the
// engine's method with `confirm: true`. The engine checks the caller too: a terminal inside a bot's or an agent's session
// counts as that session there and is refused, whatever it types.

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
  `       moss bot delete <bot>          ${t("cli.delete.botHelp")}`,
].join("\n");

interface Plan {
  method: string;
  params: Record<string, unknown>;
  what: string;
  goes: string;
  stays: string;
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
      method: "bot.delete", params: { id }, what: t("cli.delete.bot", { id: id! }),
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
  env.out(t("cli.delete.warn", { what: plan.what }));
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
    env.err(err instanceof Error ? err.message : t("cli.delete.failed"));
    return 1;
  }
}
