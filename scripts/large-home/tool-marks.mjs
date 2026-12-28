import { readFileSync, writeFileSync } from "node:fs";
if (process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw Error("Runner only");
const file = "packages/core/src/runtime-sdk/turn-loop/plugin-mcp.ts";
let text = readFileSync(file, "utf8");
function change(line, to) {
  if (text.split(line).length !== 2) throw Error("Missing instrument: " + line);
  text = text.replace(line, () => to);
}
const before = (line, to) => change(line, to + " " + line);
const after = (line, to) => change(line, line + " " + to);
before("class ChannelClient {", 'const events: unknown[] = [], keys = new WeakMap<object,string>(); function mark(key:string, phase:string){ events.push([Date.now(),key,phase]); }');
after("let channel = await this.#open();",'mark(keys.get(this) ?? "plain", "opened");');
after('this.#era = "current" in greeted ? "current" : "older";','mark(keys.get(this) ?? "plain","greeted");');
after("const client = this.#client(key, c.pluginId, name, (c.value as HostServerEntry).type);",'keys.set(client,key); mark(key, "list");');
after('point("plugin MCP: a server answered its listing");','mark(key, "answer");');
after('point("plugin MCP: listing instructions ready");','mark(key, "parsed");');
before('if (await this.#listKept(key, c, by)) continue;', 'mark(key, by ? "eligible" : "uncached");');
before('const by = this.#o.kept === undefined ? undefined : await this.#keyFor(c);','mark(key,"checking");');
after('const kept = (await this.#o.kept().catch(() => undefined))?.get(key, by);','mark(key, kept ? "hit" : "miss");');
before('const names = kept.tools.map((t) => t.name).join(", ");','mark(key,"kept");');
before('const list = () => this.#onStartTurn(() => {','mark(key,"line");');
change('const list = () => this.#onStartTurn(() => {','const list = () => (mark(key,"go"), this.#onStartTurn(() => {');
change('return this.#list(key, latest);\n            });','return this.#list(key, latest);\n            }));');
before('const onListed = this.#o.prepareListed === undefined ? this.#o.onListed','mark(key,"publish");');
after('this.#listed.set(key, published);','mark(key,"published");');
after('this.#againKeys.add(key);','mark(key,"again");');
after('this.#inflight.delete(key);','mark(key,"done");');
before('for (const task of this.#inflight.values()) this.#requested.add(task);','mark("-","request");');
before('await this.#startingSettled(Math.min(timeoutMs, MCP_STARTING_PLUGIN_WAIT_MS), signal);','mark("-","turn");');
after('await this.#startingSettled(Math.min(timeoutMs, MCP_STARTING_PLUGIN_WAIT_MS), signal);','mark("-","started");');
after('await this.#settledListings(timeoutMs, signal);','mark("-","listed");');
before('return this.#namesOf([...this.#waitedOut].flatMap','mark("-","end"); this.#o.log?.("toolclocks " + JSON.stringify(events.splice(0)));');
writeFileSync(file,text);
// The channel open above includes the wait for the plugin host to start a module.
// Separate process launch, loading the plugin and opening that module's channel.
const host = "packages/core/src/plugin-host/core-host.ts";
text = readFileSync(host,"utf8");
before("export class CorePluginHost", 'function stamp(id:string, stage:string) { console.error("moduleclock " + JSON.stringify([Date.now(),id,stage])); }');
before("const prev = this.#connectQueue;",'stamp(pluginId,"connect-line");');
before('const connected = blocking("plugin host: connect",','stamp(pluginId,"connect");');
after("const peer = connected instanceof Promise ? await connected : connected;",'stamp(pluginId,"connected");');
before('await peer.request("pluginHost.start", params);','stamp(pluginId,"module");');
after('await peer.request("pluginHost.start", params);','stamp(pluginId,"running");');
before('await peer.request("pluginHost.mcpOpen", { pluginId, server, channel: id });','stamp(pluginId,"mcp-open");');
after('await peer.request("pluginHost.mcpOpen", { pluginId, server, channel: id });','stamp(pluginId,"mcp-ready");');
writeFileSync(host,text);
