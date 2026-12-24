// The calls of one environment in a test, taken through its one door as the engine's server takes them (ipc/moss.ts).
import type { KeptThere } from "../../sessions/kept-there";
import type { MethodHandler } from "../../rpc/handler";
import type { PhoneMay } from "../../rpc/phone-door";
import { OneDoor, type OneDoorOptions } from "../one-door";

export function doored(methods: Record<string, MethodHandler>, there: () => KeptThere | undefined, phoneMay?: PhoneMay, routines?: OneDoorOptions["routines"], projectAt?: OneDoorOptions["projectAt"], more: Pick<OneDoorOptions, "done" | "along" | "where" | "listed"> = {}): Record<string, MethodHandler> {
  const door = new OneDoor({ there, ...more, ...(phoneMay === undefined ? {} : { phoneMay }), ...(routines === undefined ? {} : { routines }), ...(projectAt === undefined ? {} : { projectAt }) });
  return new Proxy(methods, { get: (all, name: string) => (all[name] === undefined ? undefined : (params: unknown, ctx: Parameters<MethodHandler>[1]) => door.through(name, params, ctx.caller, () => all[name]!(params, ctx), ctx)) });
}
