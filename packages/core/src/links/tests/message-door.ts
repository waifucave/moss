// An environment's one door in a test, as another of the person's environments brings it the person's message (daemon-parts.ts mounts it so).
import { AnyPlace } from "../../agents/places";
import { sentThere } from "../../bots/rpc";
import type { MethodHandler } from "../../rpc/handler";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { actHere } from "../../sessions/kept-there";
import type { LinkTransport } from "../../contracts/link-transport";
import type { FileDeviceRegistry } from "../../devices/registry";
import { deviceOfComputer } from "../bot-relay";

/** `came`: the calls it took, in order. */
export function mountMessageDoor(o: { name: string; host: DurableSessionHost; methods: Record<string, MethodHandler>; dev: { transport: LinkTransport; registry: FileDeviceRegistry }; came?: string[] }): () => void {
  const taken = sentThere(o.methods), level = () => "auto";
  const act = (raw: unknown, from: string) => {
    o.came?.push((raw as { method: string }).method);
    return actHere({ host: o.host, method: (name) => (name === "session.send" ? taken : undefined), self: () => ({ name: o.name, level: level() }), record: (id) => o.dev.registry.get(id) }, raw, deviceOfComputer(o.dev.registry, from));
  };
  return new AnyPlace({ kept: { act } as never, here: {} as never, files: {} as never, moves: {} as never, self: () => o.name, link: { transport: o.dev.transport, registry: o.dev.registry, level } }).mount();
}
