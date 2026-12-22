import type { PluginEnd } from "./bundled-failed";

/** The plugin a request removes or switches off, if it is one of those (a switch-off of one part leaves the plugin running). */
export function pluginEndOf(method: string, params: unknown): string | undefined {
  const p = (params ?? {}) as { id?: unknown; enabled?: unknown; part?: unknown };
  if (typeof p.id !== "string") return undefined;
  if (method === "plugin.remove" || (method === "plugin.setEnabled" && p.enabled === false && p.part === undefined)) return p.id;
  return undefined;
}

/** Records each removal or switch-off the engine accepted, with the engine log's length from just before the request. */
export function recordPluginEnds(proto: { request: (this: unknown, method: string, params?: unknown, ...rest: never[]) => unknown }, logLength: () => { log: string; length: number } | undefined, into: (PluginEnd & { log: string })[]): void {
  const original = proto.request;
  proto.request = function (this: unknown, method: string, params?: unknown, ...rest: never[]) {
    const id = pluginEndOf(method, params);
    const before = id === undefined ? undefined : logLength();
    const result = original.call(this, method, params, ...rest);
    if (id !== undefined && before !== undefined) {
      void Promise.resolve(result).then(() => { into.push({ id, at: before.length, log: before.log }); }, () => undefined);
    }
    return result;
  };
}
