// Lane D's routine methods (protocol sessions area): `routine.list`, `routine.starts` (what can start one beside a time, for the person's form),
// `routine.runs`, `routine.runNow`, `routine.webhookKey` (the user's only: a webhook key is shown once, then only a rotated one), and `routine.get`,
// `routine.create`, `routine.edit` and `routine.remove` (the person's window and their paired phone only: the routine's own file, read and rewritten). Owner: lane D.
// The list is this computer's routines; lane H's sync makes it the synced list every device shows (§8.5).
import { MOSS_ERR, SESSIONS_METHODS } from "@waifucave/moss-protocol";
import { handler, MethodError, requireUser, type MethodContext, type MethodHandler } from "../bots/rpc";
import { ContractError } from "../contracts/common";
import { requirePairedPhone, type PhoneMay } from "../rpc/phone-door";
import type { RoutineEngine } from "./engine";

/** The user, on an `app` client or on their paired phone (`requirePairedPhone`: a phone with an answer key that isn't revoked
 *  now): never a CLI or the web, a plugin, a bot's or tool's session, a peer, or the core. The host, which is also an `app`
 *  and the user, is refused before this at dispatch: the methods are `windowOnly` (ipc/moss.ts `isWindowConn`, MOSS's and
 *  MOSS Code's windows only). */
function theWindowOrPhone(ctx: MethodContext, phoneMay: PhoneMay | undefined, what: string): void {
  const user = requireUser(ctx, what);
  if (user.client === "cli" || user.client === "web") throw new MethodError(MOSS_ERR.NOT_THE_USER, `only the user's window or their paired phone can ${what}`);
  requirePairedPhone(user, phoneMay, what);
}

export function routineMethods(deps: { routines: RoutineEngine; phoneMay?: PhoneMay }): Record<string, MethodHandler> {
  const M = SESSIONS_METHODS;
  const { routines, phoneMay } = deps;
  return {
    [M.routineList.name]: handler(M.routineList, async ({ bot }) => ({ routines: routines.list(bot) })),
    [M.routineStarts.name]: handler(M.routineStarts, () => ({ computer: routines.computer, starts: routines.starts() })),
    [M.routineRuns.name]: handler(M.routineRuns, async ({ id, cursor, limit }) => {
      const before = cursor === undefined ? undefined : Number.parseInt(cursor, 10);
      const page = routines.runs(id, { ...(before === undefined || Number.isNaN(before) ? {} : { before }), ...(limit === undefined ? {} : { limit }) });
      return { runs: page.runs, ...(page.next === undefined ? {} : { next: String(page.next) }) };
    }),
    [M.routineRunNow.name]: handler(M.routineRunNow, async ({ id }, ctx) => {
      requirePairedPhone(requireUser(ctx, "run a routine now"), phoneMay, "run a routine now");
      await routines.seen(id);
      return { session: await routines.runNow(id) };
    }),
    [M.routineWebhookKey.name]: handler(M.routineWebhookKey, async ({ id, rotate }, ctx) => {
      requireUser(ctx, "see a routine's webhook key");
      return routines.revealWebhookKey(id, rotate === undefined ? {} : { rotate });
    }),
    // The gate (checked again here after the server's role list and `userOnly`): the user, on one of our programs'
    // windows (`app`) or on their paired phone; never a CLI or the web, a plugin's layer or host, a bot's or tool's
    // session, a peer, or the core.
    [M.routineEdit.name]: handler(M.routineEdit, async ({ bot, id, patch }, ctx) => {
      theWindowOrPhone(ctx, phoneMay, "edit a routine");
      const before = routines.get(id);
      // Resumed though its bot's "Sets routines by itself" is off: the person wants it, so it is theirs from now on.
      const theirs = patch.paused === false && routines.file(id)?.byItself === true && before?.state === "paused" && routines.file(id)?.paused !== true;
      const { trigger, ...rest } = patch, starts = trigger === undefined ? undefined : await routines.changedTrigger(id, bot, trigger);
      return { routine: await routines.edit(id, bot, { ...rest, ...(starts === undefined ? {} : { trigger: starts }), unasked: null, ...(theirs ? { byItself: null } : {}) }) };
    }),
    [M.routineCreate.name]: handler(M.routineCreate, async ({ bot, trigger, ...made }, ctx) => {
      theWindowOrPhone(ctx, phoneMay, "make a routine");
      if ((made.schedule === undefined) === (trigger === undefined)) throw new ContractError("invalid", "a routine has one start: a schedule or a trigger");
      if (trigger === undefined) return { routine: await routines.create(bot, made) };
      const routine = await routines.create(bot, { ...made, trigger: await routines.startOf(bot, made.name, trigger) });
      // Its address is there as the person opens it, not with the next round of the ingress; where it can't be had now, that round gets it.
      if (trigger.type === "webhook") await routines.webhook(routine.id).catch(() => undefined);
      return { routine };
    }),
    [M.routineRemove.name]: handler(M.routineRemove, async ({ bot, id }, ctx) => {
      theWindowOrPhone(ctx, phoneMay, "remove a routine");
      routines.read(id, bot);
      await routines.remove(id);
      return {};
    }),
    [M.routineGet.name]: handler(M.routineGet, async ({ bot, id }, ctx) => {
      theWindowOrPhone(ctx, phoneMay, "read a routine's instructions");
      const read = routines.read(id, bot);
      await routines.seen(id);
      return read;
    }),
  };
}
