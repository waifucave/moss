import type { PluginEnd } from "./bundled-failed";

/** The plugin a request removes or switches off, if it is one of those. */
export function pluginEndOf(method: string, params: unknown): string | undefined {
  const p = (params ?? {}) as { id?: unknown; enabled?: unknown };
  if (typeof p.id !== "string") return undefined;
  if (method === "plugin.remove" || (method === "plugin.setEnabled" && p.enabled === false)) return p.id;
  return undefined;
}

/** Records each removal or switch-off the run asks for, with the engine log's length at that moment. */
export function recordPluginEnds(proto: { request: (this: unknown, method: string, params?: unknown, ...rest: never[]) => unknown }, logLength: () => { log: string; length: number } | undefined, into: (PluginEnd & { log: string })[]): void {
  const original = proto.request;
  proto.request = function (this: unknown, method: string, params?: unknown, ...rest: never[]) {
    const id = pluginEndOf(method, params);
    const now = id === undefined ? undefined : logLength();
    if (id !== undefined && now !== undefined) into.push({ id, at: now.length, log: now.log });
    return original.call(this, method, params, ...rest);
  };
}
