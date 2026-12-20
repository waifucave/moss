// One request per call over the engine's v1 socket as a `cli` client, the way the v1 commands (`moss app`, `moss code`,
// `moss task`) reach the engine. The running engine only, never one this command starts. It reaches the engine on the
// first call, so a command that needs none (a help text) never does. main.ts passes the real socket, token and `mossCall`.
export interface V1CliDeps {
  socketPath(): string;
  endpointAnswers(path: string): Promise<boolean>;
  token(): Promise<string | undefined>;
  mossCall(endpoint: string, hello: { role: "cli"; token: string; clientName: string }, method: string, params: unknown, timeoutMs: number): Promise<unknown>;
}

export function makeV1CliCall(clientName: string, deps: V1CliDeps, timeoutMs = 30_000): (method: string, params?: unknown) => Promise<unknown> {
  // The engine is probed and the token read once per call function, not once per request: a `wait` makes hundreds.
  let ready: Promise<{ path: string; token: string }> | undefined;
  return async (method, params) => {
    ready ??= (async () => {
      const path = deps.socketPath();
      if (!(await deps.endpointAnswers(path))) throw new Error("MOSS isn't running on this environment: start it, then try again");
      const token = await deps.token();
      if (!token) throw new Error("this terminal can't reach MOSS: its token isn't readable");
      return { path, token };
    })();
    let r: { path: string; token: string };
    try { r = await ready; } catch (err) { ready = undefined; throw err; }
    return deps.mossCall(r.path, { role: "cli", token: r.token, clientName }, method, params, timeoutMs);
  };
}
