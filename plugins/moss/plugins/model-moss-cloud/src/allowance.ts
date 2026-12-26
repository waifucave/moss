// `GET /v1/allowance` (services/cloud/PROTOCOL.md): how much of the account's day is used. Percentages and times only; nobody reads an amount of money.
import type { CredentialStatus } from "@waifucave/clover-provider-runtime";
import type { PlanWindow, UsagePlanReply } from "@waifucave/moss-plugin-sdk/usage-source";

export type Ask = (init: { signal: AbortSignal }) => Promise<Response>;

const TIMEOUT_MS = 15_000;
const DAY_MINUTES = 24 * 60;

export interface Allowance { usedPercent: number; resetsAt: number; reduced: boolean; everyone?: { usedPercent: number; resetsAt: number } }

const part = (v: unknown): { usedPercent: number; resetsAt: number } | undefined => {
  const { usedPercent, resetsAt } = (v ?? {}) as { usedPercent?: unknown; resetsAt?: unknown };
  return typeof usedPercent === "number" && usedPercent >= 0 && usedPercent <= 100 && typeof resetsAt === "number" && Number.isFinite(resetsAt) ? { usedPercent, resetsAt } : undefined;
};

export function allowanceOf(v: unknown): Allowance | undefined {
  const own = part(v);
  if (own === undefined) return undefined;
  const everyone = part((v as { everyone?: unknown }).everyone);
  return { ...own, reduced: (v as { reduced?: unknown }).reduced === true, ...(everyone === undefined ? {} : { everyone }) };
}

/** Nobody is signed in to a MOSS account here, or MOSS Cloud isn't on: the core's fetch says so before anything is sent. */
const notOn = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === "no_account";

/** Whether the service serves this account, in words the person reads where it doesn't. */
export async function checked(ask: Ask): Promise<CredentialStatus> {
  let res: Response;
  try {
    res = await ask({ signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    if (notOn(err)) return { ok: false, code: "missing", message: "Sign in to your MOSS account first." };
    return { ok: false, code: "network", message: "MOSS Cloud can't be reached right now. Try again in a moment." };
  }
  const body = (await res.json().catch(() => undefined)) as { error?: { message?: unknown } } | undefined;
  if (res.ok) return allowanceOf(body) === undefined ? { ok: false, code: "network", message: "MOSS Cloud gave no answer MOSS can read." } : { ok: true };
  const said = body?.error?.message;
  return { ok: false, code: res.status === 401 || res.status === 403 || res.status === 410 ? "invalid" : "network", message: typeof said === "string" && said !== "" ? said.slice(0, 200) : "MOSS Cloud isn't available right now." };
}

/** Today's window, and for whoever runs the service the month of everybody together. */
export async function planOf(now: number, ask: Ask): Promise<UsagePlanReply> {
  let res: Response;
  try {
    res = await ask({ signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    return notOn(err) ? { notInstalled: true } : { failure: "not reached" };
  }
  if (!res.ok) {
    await res.body?.cancel();
    return { failure: `status ${res.status}` };
  }
  const a = allowanceOf(await res.json().catch(() => undefined));
  if (a === undefined) return { failure: "an answer that can't be read" };
  const windows: PlanWindow[] = [{ id: "day", kind: "other", windowMinutes: DAY_MINUTES, usedPercent: a.usedPercent, resetsAt: a.resetsAt, stale: false }];
  if (a.everyone !== undefined) windows.push({ id: "everyone", kind: "other", usedPercent: a.everyone.usedPercent, resetsAt: a.everyone.resetsAt, scope: "Everyone, this month", stale: false });
  return { reading: { source: "moss-cloud", at: now, planType: "Free", windows, ...(a.reduced ? { note: "Today’s share is smaller because many people use MOSS Cloud." } : {}) }, keep: true };
}
