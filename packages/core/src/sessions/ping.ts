// `moss ping` (`session.ping`): a script or a command on one of the person's computers tells a bot or a session something, wherever in the
// group that lives. It arrives as the engine's notice under "ping, on <computer>", never as the person's message, and starts a turn there as a
// finished background command does. From here it goes the way any delivery does (`DurableSessionHost.deliver`): to a session of this computer
// at once, to another's through the outbox (links/outbox.ts), which holds it while that computer is off and delivers it once by its id.
import type { PingResult, PingTarget, SessionView } from "@waifucave/moss-protocol";
import { ContractError, isContractError } from "../contracts/common";
import type { Delivered, DurableSessionHost } from "./durable-host";

/** The most sessions named when a name fits several. */
const NAMED_MAX = 20;

export const pingLabel = (computer: string): string => `ping, on ${computer}`;

const targetOf = (v: SessionView): PingTarget => ({ id: v.id, kind: v.kind === "bot" ? "bot" : "session", name: v.title?.trim() || v.bot || v.id, computer: v.computer });

/** Whom `to` means: the one with that id (a bot's own, or its conversation's), else those of that name, else those whose name holds it. A routine's
 *  run and an archived session are meant only by their id. */
export function pingTargets(to: string, sessions: readonly SessionView[]): SessionView[] {
  const asked = to.trim();
  const byId = sessions.find((v) => v.id === asked) ?? sessions.find((v) => v.kind === "bot" && v.bot === asked);
  if (byId !== undefined) return [byId];
  const low = asked.toLowerCase();
  if (low === "") return [];
  const named = sessions.filter((v) => v.kind !== "side-thread" && v.archived !== true).map((v) => ({ v, name: targetOf(v).name.toLowerCase() }));
  const exact = named.filter((n) => n.name === low);
  return (exact.length > 0 ? exact : named.filter((n) => n.name.includes(low))).map((n) => n.v);
}

/** How long a bot's conversation that no environment has taken up yet (right after a wake or a start) is tried again for. */
const SETTLES_MS = 20_000, SETTLES_LOOK_MS = 500;

/** Sends one ping. `computer`: this one, where it was sent from. Asked again with the same `id`, it arrives once. */
export async function ping(host: Pick<DurableSessionHost, "list" | "deliver">, computer: string, p: { to: string; text: string; now?: boolean; id: string }, has: (v: SessionView) => boolean = () => true): Promise<PingResult> {
  const found = pingTargets(p.to, host.list().filter(has));
  if (found.length === 0) throw new ContractError("not_found", `No bot or session is called "${p.to.trim()}", here or on your other environments.`);
  if (found.length > 1) return { state: "several", targets: found.slice(0, NAMED_MAX).map(targetOf) };
  const v = found[0]!;
  const until = Date.now() + SETTLES_MS;
  let r: Delivered;
  for (;;) {
    try {
      r = await host.deliver(v.id, { from: "notice", label: pingLabel(computer), text: p.text, ping: p.now === true ? "now" : "wait", deliveryId: `ping-${p.id}` });
      break;
    } catch (err) {
      if (!isContractError(err, "bot_asleep") || Date.now() >= until) throw err;
      await new Promise((again) => setTimeout(again, SETTLES_LOOK_MS));
    }
  }
  const state = r.waitingFor !== undefined ? "waiting" : r.disposition === "folded" ? "joined" : r.disposition === "turn" || r.disposition === "interrupted" ? "started" : "queued";
  return { state, targets: [targetOf(v)] };
}
