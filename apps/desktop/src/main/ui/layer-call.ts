// A part's call of its own plugin (`plugin.layer.call`) as main sends it on. Whether the person's own hand made it (`byHand`) is main's to
// say, never a page's: it is said for a `settings.set` that turns on a switch only the person turns on (`userOnly`), right after their press in
// that very part. The press is spent only then; every other call goes on as it came.
export interface LayerCallRoute {
  /** The setting's field in the plugin's own manifest, as the engine holds it. */
  field(key: string): Promise<{ userOnly?: unknown } | undefined>;
  /** Takes the person's press in this part, if there was one just now. */
  press(): boolean;
}

export async function layerCallParams(params: unknown, r: LayerCallRoute): Promise<unknown> {
  if (params === null || typeof params !== "object" || Array.isArray(params)) return params;
  const { byHand: _said, ...call } = params as { byHand?: unknown; call?: unknown; args?: unknown };
  const [key, value] = Array.isArray(call.args) ? (call.args as unknown[]) : [];
  if (call.call !== "settings.set" || typeof key !== "string" || value !== true) return call;
  return (await r.field(key).catch(() => undefined))?.userOnly === true && r.press() ? { ...call, byHand: true } : call;
}
