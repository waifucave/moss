// The person's own call on another of their environments, made by a part of this engine that carries something live from there (a browser's page,
// a screen, a card): the press goes through the one door (sessions/kept-there.ts), and what it starts is a link stream of its own.
import { ContractError } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import type { KeptThere } from "../sessions/kept-there";

/** `method` on `computer` as the person; its answer. */
export type AsPerson = (computer: string, method: string, params: Record<string, unknown>) => Promise<unknown>;

export function asPersonThere(o: {
  transport: Pick<LinkTransport, "connect">;
  /** The device of an environment by its name; undefined for one that isn't the person's now. */
  device(computer: string): string | undefined;
  /** Undefined until this engine's sessions are up. */
  there(): Pick<KeptThere, "carry"> | undefined;
  timeoutMs: number;
  thing?: string;
}): AsPerson {
  return async (computer, method, params) => {
    /** To one whose MOSS is older. */
    const older = async (): Promise<unknown> => {
      const device = o.device(computer);
      if (device === undefined) throw new ContractError("computer_offline", `${computer} isn't one of your environments now.`);
      const link = await o.transport.connect(device);
      return (await link.request<{ result?: unknown } | undefined>("peer.call", { method, params, as: { kind: "user", client: "app" }, role: "remote" }, { timeoutMs: o.timeoutMs }))?.result;
    };
    const there = o.there();
    if (there === undefined) return older();
    let late: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        there.carry(computer, method, params, older, o.thing),
        new Promise<never>((_done, fail) => { late = setTimeout(() => fail(new ContractError("timeout", `${computer} didn't answer in time.`)), o.timeoutMs); }),
      ]);
    } finally { clearTimeout(late); }
  };
}
