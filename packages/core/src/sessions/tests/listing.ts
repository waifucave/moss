// Two environments in one test that list their coding sessions on each other and bring a conversation when it is opened, wired as the daemon wires it.
import type { AnyPlace } from "../../agents/places";
import type { LinkTransport } from "../../contracts/link-transport";
import { hostForSync } from "../../daemon-session-sync";
import { SessionRecordSync } from "../../sync/session-records";
import type { DurableSessionHost } from "../durable-host";
import { KeptThere, SessionLists } from "../kept-there";

export function listing(o: { host: DurableSessionHost; transport: LinkTransport; registry: unknown; self: string; computer: () => string; peer: string; other: string; place: () => AnyPlace }): { there: KeptThere; lists: SessionLists; close(): void } {
  const { host, transport } = o;
  const up = (): boolean => transport.links().some((l) => l.peer === o.peer && l.up);
  const sync = new SessionRecordSync({ self: o.self, computer: o.computer, transport, registry: o.registry as never, host: hostForSync(host), scope: () => "account" });
  const lists = new SessionLists({ host, soonMs: 20, up: () => (up() ? [o.other] : []), offer: (c, offered) => o.place().ask(c, "session.offer", offered) });
  const there = new KeptThere({ host, others: () => [o.other], up, send: async () => ({ seq: 0 }), ask: (c, call, params) => o.place().ask(c, call, params), fetch: (_c, id) => sync.fetch(o.peer, id) });
  const linked = (): void => { there.up(o.other); void lists.up(o.other); };
  const off = transport.watch((v) => { if (v.up && v.peer === o.peer) linked(); });
  if (up()) linked();
  return { there, lists, close: () => { off(); lists.close(); sync.close(); } };
}
