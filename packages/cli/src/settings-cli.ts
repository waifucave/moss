import { AnyPluginId, PLUGINS_METHODS, SESSIONS_METHODS, HostStatusResult, PairStatus, SetupState } from "@waifucave/moss-protocol";

type Call = (method: string, params: unknown) => Promise<unknown>;
const usage = "usage: moss login|logout [provider or plugin] [index] | credentials [list [plugin] | set|remove <provider or plugin> [index]]";
const providerPlugin = (name: string) => name.startsWith("plugin:") ? name.slice(7) : name.includes("/") ? name : `moss/model-${name}`;

/** A key that is a JSON file (Google Cloud's) comes on several lines; it is kept on one. */
function onOneLine(key: string): string {
  if (!key.startsWith("{")) return key;
  try { return JSON.stringify(JSON.parse(key)); } catch { return key; }
}

/** `moss credentials list` asks every enabled plugin for its sign-ins, hundreds of requests: they go over ONE held connection (`held`).
 *  On Windows the engine makes a pipe for each new connection and allows 200 in 10 s, so a connection for each request never got through the list. */
export async function runAuthCommand(argv: readonly string[], call: Call, held: () => Promise<{ request: Call; close(): void }>, readKey: () => Promise<string>): Promise<string> {
  if (argv[0] !== "credentials" || (argv[1] ?? "list") !== "list" || argv.length > 2) return runAuth(argv, call, readKey);
  const connection = await held();
  try { return await runAuth(argv, (method, params) => connection.request(method, params), readKey); }
  finally { connection.close(); }
}

export async function runAuth(argv: readonly string[], call: Call, readKey: () => Promise<string>): Promise<string> {
  const [cmd, ...args] = argv;
  const action = cmd === "credentials" ? args.shift() ?? "list" : cmd;
  const list = async (id: string) => {
    if (!AnyPluginId.safeParse(id).success) throw new Error(usage);
    // The name came from the person's typing, which can be a key put in the wrong place: no engine error is passed on, so
    // nothing typed there is printed back.
    try { return PLUGINS_METHODS.pluginAuthList.result.parse(await call("plugin.auth.list", { id })).auth; }
    catch { throw new Error("Unknown plugin, or MOSS couldn't read its sign-ins. Check moss plugin list."); }
  };
  if (cmd === "credentials" && action === "list") {
    if (args.length > 1 || args[0]?.startsWith("-")) throw new Error(usage);
    const ids = args[0] ? [providerPlugin(args[0])] :
      (await call("plugin.list", {}) as { plugins: { id: string; enabled: boolean }[] }).plugins.filter(p => p.enabled).map(p => p.id);
    const lines: string[] = [];
    // Each call opens a connection. Bound concurrent reads even on a large installation.
    for (let i = 0; i < ids.length; i += 6) {
      const rows = await Promise.all(ids.slice(i, i + 6).map(async id =>
        (await list(id)).map(a => `${id}  ${a.index}  ${a.method}  ${a.state}${a.name ? `  ${a.name}` : ""}`)));
      lines.push(...rows.flat());
    }
    return lines.join("\n") || "No sign-ins available.";
  }
  if (!action || !["login", "logout", "set", "remove"].includes(action) || args.length > 2 ||
      (cmd === "credentials" && (!args[0] || !["set", "remove"].includes(action)))) throw new Error(usage);
  if (args[0] === "--anthropic-console") throw new Error("Anthropic Console offers no plugin sign-in. Use moss login anthropic for an API key.");
  const aliases = action === "login" ? new Map([["--anthropic-key", "anthropic"], ["--api-key", "openai"]])
    : new Map([["--openai", "openai"], ["--anthropic", "anthropic"]]);
  const name = args[0] ?? "codex-oauth";
  if (name.startsWith("-") && (!aliases.has(name) || args.length !== 1 || cmd === "credentials")) throw new Error(usage);
  const id = providerPlugin(aliases.get(name) ?? name);
  if (!AnyPluginId.safeParse(id).success || (args[1] !== undefined && !/^(0|[1-9]\d?)$/.test(args[1]))) throw new Error(usage);
  const entries = await list(id);
  const entry = args[1] === undefined ? (entries.length === 1 ? entries[0] : undefined) : entries.find(a => a.index === Number(args[1]));
  if (!entries.length) throw new Error("This plugin offers no sign-in.");
  if (!entry) throw new Error(`Choose a sign-in index from moss credentials list ${name}`);
  const target = { id, index: entry.index };
  if (action === "remove" || action === "logout") {
    const result = PLUGINS_METHODS.pluginAuthSignOut.result.parse(await call("plugin.auth.signOut", target));
    return "card" in result ? "Confirm sign-out in MOSS." : `${id} signed out`;
  }
  const key = entry.method === "api-key" ? onOneLine((await readKey()).trim()) : undefined;
  if (key !== undefined && (!key || key === "{" || key.length > 8192 || /[\r\n]/.test(key))) throw new Error(key.startsWith("{") ? `Enter one API key. A key that is a file goes in like this: moss login ${name} ${entry.index} < key.json` : "Enter one API key.");
  // Never forward an exception containing the submitted value to the terminal.
  const raw = await call("plugin.auth.signIn", key === undefined ? target : { ...target, key }).catch(error => {
    if (key !== undefined) throw new Error("MOSS could not save the key. Check the key and your sign-in permissions.");
    throw error;
  });
  const result = PLUGINS_METHODS.pluginAuthSignIn.result.parse(raw);
  if (result.authorizeUrl && key === undefined) return `Open this link to finish signing in:\n${result.authorizeUrl}\nCheck with moss credentials list ${id}`;
  if (result.state === "failed" || result.state === "signed-out") throw new Error("Sign-in failed.");
  return `${id} ${result.state}`;
}

export async function runModel(args: readonly string[], call: Call): Promise<string> {
  if (!args.length || (args.length === 1 && args[0] === "list")) {
    const result = SESSIONS_METHODS.modelsList.result.parse(await call("models.list", {}));
    return [`Default: ${result.default ?? "none"}`, ...result.models.map(m => m.id)].join("\n");
  }
  if (args.length !== 1 || !args[0] || args[0].startsWith("-")) throw new Error("usage: moss model [provider/model]");
  const { setup } = SESSIONS_METHODS.modelsSetDefault.result.parse(await call("models.setDefault", { model: args[0] }));
  return `Default: ${setup.default?.model ?? "none"}`;
}

export async function readStatus(call: Call): Promise<string> {
  const [host, pair, setup] = await Promise.all([
    call("host.status", {}).then(r => HostStatusResult.parse(r)),
    call("pair.status", {}).then(r => PairStatus.parse(r)),
    call("setup.state", {}).then(r => SetupState.parse(r)),
  ]);
  return [
    `MOSS host: ${host.state} · crashes: ${host.crashes}${host.gaveUp ? " (stopped retrying)" : ""}`,
    `Bots: ${pair.bots.length} · agents: ${pair.agents} · routines: ${pair.routines}${pair.safeMode ? " · safe mode" : ""}`,
    `Setup: ${setup.ready ? "ready" : "missing " + setup.missing.join(", ")} · default: ${setup.default?.model ?? "none"}`,
    `Providers: ${setup.providers.join(", ") || "none"}`,
  ].join("\n");
}
