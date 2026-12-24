// The library's kept files between the person's environments (`link.library`), over the link they already have. Taken only from one of them.
import { DEVICES_METHODS, type LibraryLinkCall } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../../contracts/common";
import type { LinkTransport } from "../../contracts/link-transport";
import type { FileDeviceRegistry } from "../../devices/registry";
import { outWords } from "../../links/away";
import { deviceOfComputer, peerComputer } from "../../links/bot-relay";
import type { KeptFiles } from "./index";

const LINK = DEVICES_METHODS.linkLibrary;
type Registry = Pick<FileDeviceRegistry, "get" | "list">;

/** Asks another environment; files go behind everything else on the link. */
export function askLibrary(o: { transport: Pick<LinkTransport, "connect">; registry: Registry; self(): string }): (computer: string, call: LibraryLinkCall, params: Record<string, unknown>) => Promise<unknown> {
  return async (computer, call, params) => {
    const device = deviceOfComputer(o.registry, computer);
    if (device === undefined) throw new ContractError("computer_offline", outWords(computer));
    const link = await o.transport.connect(device);
    return (await link.request<{ result: unknown }>(LINK.name, { computer: o.self(), call, params }, { timeoutMs: 60_000, ...(call === "read" ? { priority: "files" as const } : {}) }))?.result;
  };
}

export function answerLibrary(o: { transport: Pick<LinkTransport, "handle">; registry: Registry; files: KeptFiles }): Unsubscribe {
  return o.transport.handle(LINK.name, async (raw, from) => {
    const p = LINK.params.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", "not a question about the library");
    return { result: await o.files.answer(peerComputer(o.registry, from, p.data.computer, raw), p.data.call, p.data.params) };
  });
}
