// The card collector (a preload, `card-drawing.test.ts`): every approval request a run of the engine's own tests makes is raised once
// more on a real broker of its own, and the card it makes is kept with the source file that asked for it. Nothing about the run
// changes: the tests' own brokers answer as they did. Writes one JSON line a card to `MOSS_CARD_COLLECT` as the process ends.
import { appendFileSync } from "node:fs";
import { MossApprovalBroker, type MossApprovalRequest } from "../../src/approvals/broker";
import { FakeApprovalBroker } from "../../src/contracts/fakes/approval-broker";
import { FakeClock } from "../../src/contracts/fakes/clock";

const out = process.env.MOSS_CARD_COLLECT;
const NAMES: Record<string, string> = { cook: "Cook", luna: "Luna", alpha: "Alpha" };

/** The source file that made the request: the first one of the engine's own on the stack that isn't the broker's. */
function siteOf(stack: string): string | undefined {
  for (const line of stack.split("\n")) {
    const at = /packages[\\/]core[\\/]src[\\/]([^:)]+\.ts)/.exec(line)?.[1]?.replaceAll("\\", "/");
    if (at !== undefined && at !== "approvals/broker.ts" && !at.startsWith("contracts/")) return at;
  }
  return undefined;
}

const kept = new Set<string>();
function keep(req: MossApprovalRequest): void {
  const site = siteOf(new Error().stack ?? "");
  if (out === undefined || site === undefined) return;
  try {
    const own = new MossApprovalBroker({ clock: new FakeClock(), levels: () => req.level ?? "ask-risky" });
    own.setBotNames((id) => NAMES[id]);
    const { signal: _signal, ...plain } = req as MossApprovalRequest & { signal?: unknown };
    const id = own.raiseHeld(plain, () => {});
    const card = id === undefined ? undefined : own.get(id)?.card;
    if (card === undefined) return;
    const line = JSON.stringify({ site, card });
    const shape = JSON.stringify([site, card.kind, card.change, Object.entries(card.fields).map(([n, v]) => [n, v?.type]), card.options.map((o) => o.id)]);
    if (kept.has(shape)) return;
    kept.add(shape);
    appendFileSync(out, `${line}\n`);
  } catch { /* a request the test made to be refused */ }
}

for (const proto of [MossApprovalBroker.prototype, FakeApprovalBroker.prototype] as { request: (...a: never[]) => unknown; raiseHeld?: (...a: never[]) => unknown }[]) {
  for (const door of ["request", "raiseHeld"] as const) {
    const real = proto[door];
    if (typeof real !== "function") continue;
    let inside = false;
    proto[door] = function (this: unknown, ...a: never[]) {
      if (!inside) { inside = true; try { keep(a[0] as unknown as MossApprovalRequest); } finally { inside = false; } }
      return real.apply(this, a);
    };
  }
}
