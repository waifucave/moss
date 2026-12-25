// `Suggest`: an agent or a bot finds a connector or a plugin that would help with what the person asked, and proposes one. Three places are
// looked in: MOSS's own list (`connector-list.ts`), the plugin indexes the person added, and the official MCP registry, asked live for the
// words and never downloaded. Anyone can publish in that registry, so each of its finds says who is behind it and that MOSS hasn't checked it.
//
// Proposing is all it does: the plugin lands found and asks for the person's OK on its own card, as any install does. One proposal waits at a
// time in a session, and what the person refused isn't proposed there again: both are kept with the session, so an engine that starts anew knows them,
// and a refusal goes along when the session moves.
import type { InstallSource, PluginState } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { PluginRecord, RegistryChange } from "../contracts/plugin-registry";
import type { Suggestion } from "../sessions/durable-host";
import { addedAs, connectorAt, connectorList } from "./connector-list";
import type { IndexFetch } from "./indexes/client";

export const REGISTRY_ADDRESS = "https://registry.modelcontextprotocol.io/v0.1/servers";
const ANSWER_MAX = 4 * 1024 * 1024;
const WORDS_MAX = 3, FROM_REGISTRY = 8, FROM_INDEXES = 6, ASKED_FOR = 30;
/** Words every connector has, which find nothing. */
const EMPTY_WORDS = new Set(["mcp", "server", "servers", "connector", "connectors", "plugin", "plugins", "tool", "tools", "app", "api", "the", "and", "for", "my", "with", "a", "an", "to", "of", "in", "on"]);

export interface SuggestAnswer { text: string; isError: boolean }

export interface SuggestDeps {
  plugins(): readonly PluginRecord[];
  /** The indexes' plugins that match one word. */
  indexed(word: string): readonly { id: string; index: string; name?: unknown; description?: unknown }[];
  fetch: IndexFetch;
  /** Installs as the person's own press would: the folder lands found, its OK card is raised. `session` wanted it. */
  install(session: string, source: InstallSource, wish: { why: string; about?: string[] }): Promise<{ id: string; state: PluginState; card?: string }>;
  /** Takes a plugin away again that a proposal brought and the person refused. */
  remove(id: string): Promise<void>;
  watch(fn: (change: RegistryChange) => void): Unsubscribe;
  /** It was proposed in this session: should its server ask for a sign-in after the yes, that session shows it. */
  addedFrom(session: string, pluginId: string): void;
  /** What a session keeps of its proposals (`DurableSessionHost`). */
  sessions: {
    refusedSuggestions(id: string): readonly string[];
    refuseSuggestion(id: string, key: string): void;
    suggestion(id: string): Suggestion | undefined;
    setSuggestion(id: string, suggestion: Suggestion | undefined): void;
    suggestedBy(plugin: string): string[];
  };
  log?(line: string): void;
}

/** One find that can be proposed: `key` is what a refusal is kept by. */
interface Find { source: InstallSource; key: string; name: string; /** What the card says of it and of who is behind it, where MOSS's own list doesn't. */ about?: string[] }

/** Somebody else's words in one line, quoted: never a line or an instruction of their own. */
const quoted = (text: string, max: number): string => { const t = text.replace(/\s+/g, " ").trim(); return JSON.stringify(t.length > max ? `${t.slice(0, max - 1)}…` : t); };
const plain = (t: unknown): string => (typeof t === "string" ? t : t !== null && typeof t === "object" ? String((t as { en?: unknown }).en ?? Object.values(t)[0] ?? "") : "");

export function wordsOf(text: string): string[] {
  const words = text.toLowerCase().split(/[^\p{L}\p{N}.-]+/u).filter((w) => w.length > 1 && !EMPTY_WORDS.has(w));
  return [...new Set(words)].slice(0, WORDS_MAX);
}

/** Who published a registry name: its first half is a domain written backwards, or a GitHub account, which the registry makes a publisher prove. */
export function publisherOf(name: string): string {
  const space = name.split("/")[0]!;
  const hub = /^io\.github\.(.+)$/i.exec(space);
  return hub !== null ? `the GitHub account ${hub[1]}` : `the domain ${space.split(".").reverse().join(".")}`;
}

interface Listed { name: string; title?: string; description: string; address: string }

/** What of the registry's answer can be added here: listed now, and reached over the web without a key or a value to fill in first. */
export function addableOf(answer: unknown): Listed[] {
  const servers = (answer as { servers?: unknown } | null)?.servers;
  if (!Array.isArray(servers)) throw new Error("it answered something else than a list");
  return servers.flatMap((entry: unknown): Listed[] => {
    const e = entry as { server?: Record<string, unknown>; _meta?: Record<string, { status?: unknown } | undefined> } | null;
    const s = e?.server;
    const status = e?._meta?.["io.modelcontextprotocol.registry/official"]?.status;
    if (typeof s?.name !== "string" || s.name.length > 200 || (status !== undefined && status !== "active") || !Array.isArray(s.remotes)) return [];
    const remote = (s.remotes as { type?: unknown; url?: unknown; headers?: unknown; variables?: unknown }[]).find((r) =>
      r?.type === "streamable-http" && typeof r.url === "string" && /^https:\/\/[^{}\s]+$/.test(r.url) && URL.canParse(r.url)
      && !(Array.isArray(r.headers) && r.headers.length > 0) && r.variables === undefined);
    return remote === undefined ? [] : [{ name: s.name, ...(typeof s.title === "string" ? { title: s.title } : {}), description: typeof s.description === "string" ? s.description : "", address: remote.url as string }];
  });
}

export class Suggestions {
  /** What each session was shown, by the id it may propose. */
  readonly #shown = new Map<string, Map<string, Find>>();
  /** The sessions whose proposal is being added right now. */
  readonly #adding = new Set<string>();
  readonly #o: SuggestDeps;
  readonly #stop: Unsubscribe;

  constructor(o: SuggestDeps) {
    this.#o = o;
    this.#stop = o.watch((c) => { if (c.type === "plugin") this.#answered(c.id, c.state); else if (c.type === "removed") this.#answered(c.id, undefined); });
  }

  close(): void { this.#stop(); }

  async run(session: string, input: unknown): Promise<SuggestAnswer> {
    const { words, id, why } = (typeof input === "object" && input !== null ? input : {}) as { words?: unknown; id?: unknown; why?: unknown };
    if (typeof id === "string" && id.trim() !== "") return this.#propose(session, id.trim(), typeof why === "string" ? why.trim() : "");
    if (typeof words === "string" && words.trim() !== "") return this.#find(session, words.slice(0, 200));
    return { text: "Suggest needs `words` to look for, or the `id` of one it found.", isError: true };
  }

  async #find(session: string, text: string): Promise<SuggestAnswer> {
    const words = wordsOf(text);
    if (words.length === 0) return { text: "Name what the user works with, such as the service or the kind of thing.", isError: true };
    const plugins = this.#o.plugins();
    const shown = new Map<string, Find>();
    const has = (t: string) => words.filter((w) => t.toLowerCase().includes(w)).length;
    const said: string[] = [];

    const own = connectorList(plugins).map((c) => ({ c, n: has(`${c.id} ${c.name} ${c.about}`) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
    for (const { c } of own) shown.set(c.id, { source: { from: "wrap", kind: "mcp-url", value: c.address }, key: c.address, name: c.name });
    said.push(own.length === 0 ? "MOSS's own list of connectors: nothing for these words." : ["MOSS's own list of connectors, each checked with its maker:",
      ...own.map(({ c }) => `- id ${JSON.stringify(c.id)} · ${c.name} · ${c.about}${c.limit === undefined ? "" : ` ${c.limit}`}${c.plugin === undefined ? "" : ` · already added as ${c.plugin}`}`)].join("\n"));

    const seen = new Set<string>();
    const indexed = words.flatMap((w) => this.#o.indexed(w)).filter((e) => !seen.has(`${e.index} ${e.id}`) && seen.add(`${e.index} ${e.id}`)).slice(0, FROM_INDEXES);
    for (const e of indexed) shown.set(`index:${e.id}`, { source: { from: "index", id: e.id, index: e.index } as InstallSource, key: `index:${e.id}`, name: plain(e.name) || e.id });
    if (indexed.length > 0) said.push(["The plugin indexes the user added:", ...indexed.map((e) => `- id ${JSON.stringify(`index:${e.id}`)} · ${quoted(plain(e.name) || e.id, 80)} · ${quoted(plain(e.description), 160)} · from ${new URL(e.index).hostname}${plugins.some((p) => p.id === e.id) ? " · already added" : ""}`)].join("\n"));

    try {
      const answers = await Promise.all(words.map(async (w) => addableOf(JSON.parse(new TextDecoder().decode(await this.#o.fetch(`${REGISTRY_ADDRESS}?${new URLSearchParams({ search: w, limit: String(ASKED_FOR), version: "latest" })}`, ANSWER_MAX))))));
      const found = new Map<string, Listed>();
      // One of MOSS's own list is there already, or held back for a reason.
      for (const s of answers.flat()) if (connectorAt(s.address) === undefined && !found.has(s.name)) found.set(s.name, s);
      const rank = (s: Listed) => (s.name.split("/")[0]!.toLowerCase().split(".").some((part) => words.includes(part)) ? 10 : 0) + has(`${s.name} ${s.title ?? ""}`) * 2 + has(s.description);
      const best = [...found.values()].sort((a, b) => rank(b) - rank(a)).slice(0, FROM_REGISTRY);
      for (const s of best) shown.set(`registry:${s.name}`, { source: { from: "wrap", kind: "mcp-url", value: s.address }, key: s.address, name: s.title ?? s.name,
        about: [`MOSS hasn't checked this one. The official MCP registry lists it, published by ${publisherOf(s.name)}.`, ...(s.description.trim() === "" ? [] : [`It says of itself: ${quoted(s.description, 300)}`])] });
      said.push(best.length === 0 ? "The official MCP registry: nothing that can be added for these words." : [
        "The official MCP registry. Anyone can publish there and MOSS has NOT checked these: say who is behind one when you propose it, and prefer the maker's own.",
        ...best.map((s) => { const plugin = addedAs(plugins, s.address); return `- id ${JSON.stringify(`registry:${s.name}`)} · ${quoted(s.title ?? s.name, 80)} · ${quoted(s.description, 160)} · published by ${publisherOf(s.name)}, runs at ${new URL(s.address).hostname}${plugin === undefined ? "" : ` · already added as ${plugin}`}`; }),
      ].join("\n"));
    } catch (err) {
      this.#o.log?.(`suggest: the MCP registry wasn't read: ${err instanceof Error ? err.message : String(err)}`);
      said.push("The official MCP registry couldn't be reached just now, so only the lists above were looked in.");
    }
    this.#shown.set(session, shown);
    if (shown.size > 0) said.push("Nothing was added. Propose one, the one that helps most, by calling Suggest again with its `id`; it asks the user.");
    return { text: said.join("\n\n"), isError: false };
  }

  async #propose(session: string, id: string, why: string): Promise<SuggestAnswer> {
    const known = connectorList([]).find((c) => c.id === id);
    const find: Find | undefined = this.#shown.get(session)?.get(id) ?? (known === undefined ? undefined : { source: { from: "wrap", kind: "mcp-url", value: known.address }, key: known.address, name: known.name });
    if (find === undefined) return { text: `There is no ${JSON.stringify(id.slice(0, 120))} among what Suggest found in this session. Look for it with \`words\` first.`, isError: true };
    const { sessions } = this.#o;
    const waits = sessions.suggestion(session);
    // (One that was answered where nobody listened, as the engine started.)
    if (waits !== undefined) this.#answered(waits.plugin, this.#state(waits.plugin));
    if (sessions.refusedSuggestions(session).includes(find.key)) return { text: "The user said no to this one in this session. Don't propose it again here.", isError: true };
    if (this.#adding.has(session) || sessions.suggestion(session) !== undefined) return { text: "One proposal of this session waits for the user's answer already. Go on without it, and propose no other until then.", isError: true };
    const plugins = this.#o.plugins();
    const there = find.source.from === "wrap" ? plugins.find((p) => p.id === addedAs(plugins, find.key)) : plugins.find((p) => p.id === (find.source as { id: string }).id);
    if (there !== undefined) {
      return { text: there.state === "found" ? `${there.id} is there already and waits for the user's OK on the Plugins page.`
        : there.state === "refused" ? `The user said no to ${there.id} before. They can allow it on the Plugins page.`
        : there.state === "off" ? `${there.id} is added already, but switched off: the user can switch it on on the Plugins page.`
        : `${there.id} is added already: find its tools with Glossary.`, isError: false };
    }
    if (why === "") return { text: "Say why with `why`: one short sentence for the user of what you need it for, in their language. It stands on the card.", isError: true };
    this.#adding.add(session);
    try {
      const made = await this.#o.install(session, find.source, { why, ...(find.about === undefined ? {} : { about: find.about }) });
      sessions.setSuggestion(session, { key: find.key, plugin: made.id });
      this.#o.addedFrom(session, made.id);
      // The answer can be there before this line.
      this.#answered(made.id, this.#state(made.id));
      return { text: "The user is asked on a card whether to add it. Nothing is added or connected before their yes, and you aren't told their answer here: go on without it, and say in a sentence what it would help with. After a yes its tools are found with Glossary; a service that wants an account asks the user to sign in by itself.", isError: false };
    } catch (err) {
      return { text: `It couldn't be proposed: ${err instanceof ContractError ? err.message : "adding it failed"}.`, isError: true };
    } finally {
      this.#adding.delete(session);
    }
  }

  #state(plugin: string): PluginState | undefined { return this.#o.plugins().find((p) => p.id === plugin)?.state; }

  /** The person answered, or it is gone. A refused proposal is taken away again: nothing of it was there before. */
  #answered(plugin: string, state: PluginState | undefined): void {
    if (state === "found") return;
    const { sessions } = this.#o;
    for (const session of sessions.suggestedBy(plugin)) {
      const { key } = sessions.suggestion(session)!;
      sessions.setSuggestion(session, undefined);
      if (state !== "refused") continue;
      sessions.refuseSuggestion(session, key);
      void this.#o.remove(plugin).catch((err: unknown) => this.#o.log?.(`suggest: ${plugin} wasn't taken away after the no: ${err instanceof Error ? err.message : String(err)}`));
    }
  }
}

export const SUGGEST_NAME = "Suggest";
export const SUGGEST_DESCRIPTION = [
  "Find a connector or plugin that would help with what the user asked, and propose it to them. Use it when they mention a service or a kind of",
  "data you have no tool for (their notes, issues, calendar, a shop, a database), never to advertise. `words` looks in MOSS's own list, the user's",
  "plugin indexes and the official MCP registry, and says who is behind each find. `id` proposes one of them: the user decides on a card, nothing",
  "is added before. At most one at a time, and never again in this session what they said no to.",
].join(" ");
export const SUGGEST_SCHEMA = {
  type: "object",
  properties: {
    words: { type: "string", description: "One to three words for what is needed: the service's name (\"notion\"), or the kind of thing (\"calendar\")." },
    id: { type: "string", description: "The id of one find, as Suggest listed it: proposes it to the user." },
    why: { type: "string", description: "With `id`: one short sentence for the user, in their language, of what you need it for (\"To read the issue you named\"). It stands on the card." },
  },
  additionalProperties: false,
} as const;
