// Two environments in a test, the person's call from one answered by the other: by the one door as the daemon wires it (links/as-person.ts,
// agents/places.ts, sessions/kept-there.ts `actHere`), or as an older MOSS answers it (`peer.call`).
import { OlderPlace } from "../src/agents/older-place";
import { asPersonThere, type AsPerson } from "../src/links/as-person";
import { peerCall } from "../src/links/peer-call";
import type { MethodHandler } from "../src/rpc/handler";
import { actHere, KeptThere, type KeptAct } from "../src/sessions/kept-there";

interface Wire {
  handle(method: string, fn: (params: unknown, from: string) => unknown): unknown;
  connect(device: string): Promise<{ request(method: string, params?: unknown): Promise<unknown> }>;
}

/** What `handlers` answer on the environment behind `wire`; `older`: only as an older MOSS does. */
export function servesPerson(wire: unknown, handlers: Record<string, MethodHandler>, o: { older?: boolean } = {}): void {
  const at = wire as Wire;
  at.handle("peer.call", (params, from) => peerCall({
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
    dispatch: async (method, p, caller) => { const h = handlers[method]; if (h === undefined) throw new Error(`no ${method}`); return h(p, { caller }); },
  }, params, from));
  if (o.older !== true) at.handle("link.agent.place", async (raw, from) => ({ result: await actHere({ host: {} as never, method: (name) => handlers[name] }, (raw as { params: unknown }).params, from) }));
}

/** The person's call from the environment behind `wire`. */
export function callsAsPerson(wire: unknown, device: (computer: string) => string | undefined): AsPerson {
  const at = wire as Wire;
  const there = new KeptThere({
    host: {} as never, send: async () => { throw new Error("no message here"); },
    ask: async (computer, call, params: KeptAct | Record<string, unknown>) => {
      const link = await at.connect(device(computer)!);
      try { return (await link.request("link.agent.place", { computer: "Here", call, params }) as { result: unknown }).result; } catch (err) {
        if (err instanceof Error && err.message.includes("serves no")) throw new OlderPlace("refused", `${computer}'s MOSS is older`);
        throw err;
      }
    },
  });
  return asPersonThere({ transport: at as never, device, there: () => there, timeoutMs: 5_000 });
}
