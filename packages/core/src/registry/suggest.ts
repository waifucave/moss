// `Suggest`: an agent or a bot finds a connector or a plugin that would help with what the person asked, and proposes one. Three places are
// looked in: MOSS's own list (`connector-list.ts`), the plugin indexes the person added, and the official MCP registry, asked live for the
// words and never downloaded. Anyone can publish in that registry, so each of its finds says who is behind it and that MOSS hasn't checked it.
//
// Proposing is all it does: the plugin lands found and asks for the person's OK on its own card, as any install does. One proposal waits at a
// time in a session, and what the person refused isn't proposed there again: both are kept with the session, so an engine that starts anew knows them,
// and a refusal goes along when the session moves.
import { toolPreview } from "../tool-preview";
import type { InstallSource, PluginState } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";
import { RUNNING_STATES, type PluginRecord, type RegistryChange } from "../contracts/plugin-registry";
import type { Suggestion } from "../sessions/durable-host";
import { addedAs, byBrowser, connectorAt, connectorList, foundBy, MAC_PARTS, partList, setUpList, whereNotThere } from "./connector-list";
import type { IndexFetch } from "./indexes/client";
import { fitting, NAMED, type Said } from "./word-match";

export const REGISTRY_ADDRESS = "https://registry.modelcontextprotocol.io/v0.1/servers";
const DAY_MS = 24 * 60 * 60_000;
const WHY = "Say why with `why`: what you need it for, as the words that follow \"wants to\" (\"find an evening when you are free\"). They stand on the card.";
const ANSWER_MAX = 4 * 1024 * 1024;
const WORDS_MAX = 3, FROM_REGISTRY = 8, FROM_INDEXES = 6, ASKED_FOR = 30;
/** Words every connector has, which find nothing. */
const EMPTY_WORDS = new Set(["mcp", "server", "servers", "connector", "connectors", "plugin", "plugins", "tool", "tools", "app", "api", "the", "and", "for", "my", "with", "a", "an", "to", "of", "in", "on"]);

/** What the conversation is told once something it proposed is connected, or isn't. */
export const connectedText = (name: string, end: "connected" | "not-allowed"): string => (end === "connected"
  ? `The user connected ${name}. Its tools are there now: find them with Glossary and go on with what they asked before, without asking again. If nothing waits for it, say in one short sentence that it is connected.`
  : `The user wants ${name}, but macOS doesn't allow it yet. Tell them in one short sentence: it is switched on for MOSS Connect on this Mac in System Settings › Privacy & Security. Then go on without it.`);

/** What it is told when the person said yes on their phone: its page opens there, and `signIn`: one step is left for this environment. */
export const setUpAwayText = (name: string, environment: string, signIn = false): string =>
  `The user said yes to setting up ${name}, on another device. On a phone its page opens there, in MOSS's Settings, Plugins, ${name}: the steps, and the fields for what they enter, which never goes into the chat. ${signIn ? `Only the sign-in at the end is made on ${environment}, on the same page of MOSS there. ` : ""}Say what comes next in one short sentence. You are told here once ${name} is connected, and then go on with what they asked.`;

export interface SuggestAnswer { text: string; isError: boolean }

export interface SuggestDeps {
  plugins(): readonly PluginRecord[];
  /** The indexes' plugins that match one word. */
  indexed(word: string): readonly { id: string; index: string; name?: unknown; description?: unknown }[];
  fetch: IndexFetch;
  /** Installs as the person's own press would: the folder lands found, its OK card is raised. `session` wanted it. */
  install(session: string, source: InstallSource, wish: { why: string; about?: string[] }): Promise<{ id: string; state: PluginState; card?: string }>;
  /** Raises the card of one of the person's own apps on this computer (`plugin-host/part-connect.ts`); its end comes to `partEnded`. */
  connectPart?(session: string, plugin: string, wish: { why: string }): Promise<void>;
  /** Raises the card of a service the person sets up by hand (`plugin-host/set-up-cards.ts`); its answer comes to `setUpAnswered`. */
  setUp?(session: string, plugin: string, wish: { why: string }): Promise<void>;
  /** What the person wrote last in the session. */
  said?(session: string): string | undefined;
  /** The other environments of the person that have one of their own apps connected, by the part's plugin; none for a session without `run_tool`, which couldn't use them. */
  elsewhere?(session: string, plugin: string): readonly { name: string; online: boolean }[];
  /** This computer's system, for what it can offer. */
  os?: string;
  /** What is known of the session now: a side thread proposes nothing, and a turn the person didn't begin only one thing a day. */
  turn?(session: string): { side?: boolean; own?: boolean };
  /** When a turn the person didn't begin last proposed something, over all of them (epoch ms). */
  lastOwn?: { get(): number | undefined; set(at: number): void };
  /** Tells the conversation, so that it goes on with what it was doing. */
  tell?(session: string, text: string): void;
  now?(): number;
  /** What a plugin that is added and on still waits for, in words; the person is shown its sign-in in this session. */
  waiting?(session: string, plugin: string): string | undefined;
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
interface Find { source: InstallSource | { from: "part" | "set-up"; id: string }; key: string; name: string; /** What the card says of it and of who is behind it, where MOSS's own list doesn't. */ about?: string[] }

/** Whether a service set up by hand still has a sign-in after its codes are there. */
const signsIn = (p: PluginRecord | undefined): boolean => p === undefined || setUpList([p]).length === 0 || Object.values((p.manifest as { contributes?: { mcpServers?: Record<string, { oauth?: unknown }> } } | undefined)?.contributes?.mcpServers ?? {}).some((s) => s.oauth !== undefined);

/** Somebody else's words in one line, quoted: never a line or an instruction of their own. */
const quoted = (text: string, max: number): string => { const t = text.replace(/\s+/g, " ").trim(); return JSON.stringify(toolPreview(t, max)); };
const plain = (t: unknown): string => (typeof t === "string" ? t : t !== null && typeof t === "object" ? String((t as { en?: unknown }).en ?? Object.values(t)[0] ?? "") : "");

/** What the person wrote last, from a session's rows. */
export const lastSaid = (rows: readonly unknown[]): string | undefined => {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i] as { type?: unknown; input?: { from?: unknown; text?: unknown } };
    if (r?.type === "input" && r.input?.from === "user" && typeof r.input.text === "string") return r.input.text;
  }
  return undefined;
};

export function wordsOf(text: string, most = WORDS_MAX): string[] {
  const words = text.toLowerCase().split(/[^\p{L}\p{N}.-]+/u).map((w) => w.replace(/^[.-]+|[.-]+$/g, "")).filter((w) => w.length > 1 && !EMPTY_WORDS.has(w));
  return [...new Set(words)].slice(0, most);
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
  /** The person's own apps whose card waits, or whose question at macOS does. */
  readonly #parts = new Set<string>();
  /** A proposal the person said yes to, and the session that waits for it. */
  readonly #accepted = new Map<string, string>();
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
    const seen = new Set<string>();
    const everyText = (t: unknown): string => (typeof t === "string" ? t : t !== null && typeof t === "object" ? Object.values(t).join(" ") : "");
    const looked = [
      ...MAC_PARTS.map((p) => ({ in: "parts" as const, id: p.id, said: { name: `${p.id} ${p.name} ${p.finds}`, about: p.about } })),
      ...connectorList(plugins).map((c) => ({ in: "own" as const, id: c.id, c, said: { name: `${c.id} ${c.name} ${foundBy(c.id)}`, about: c.about } })),
      ...words.flatMap((w) => this.#o.indexed(w)).filter((e) => !seen.has(`${e.index} ${e.id}`) && seen.add(`${e.index} ${e.id}`)).map((e) => ({ in: "indexed" as const, id: e.id, e, said: { name: `${e.id} ${everyText(e.name)}`, about: everyText(e.description) } })),
      ...setUpList(plugins).map((p) => ({ in: "by-hand" as const, id: p.id, p, said: { name: `${p.id} ${p.name} ${foundBy(p.id)}`, about: p.about } })),
    ];
    // Connected on another environment that is on: its tools answer from there, and it isn't offered again here.
    const elsewhere = new Map(MAC_PARTS.filter((p) => plugins.find((x) => x.id === p.plugin)?.enabled !== true).map((p) => [p.id, this.#on(session, p.plugin)] as const).filter(([, on]) => on.length > 0));
    const here = new Map(partList(plugins, this.#o.os).map((p) => [p.id, p] as const));
    const could = looked.filter((x) => x.in !== "parts" || elsewhere.has(x.id) || here.has(x.id));
    const named = byBrowser(words);
    const fits = fitting(words, could.map((x) => x.said), named.length > 0);
    const found = could.map((x, i) => ({ ...x, n: fits[i]! })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
    const apps = found.flatMap((x) => (x.in === "parts" ? [x] : [])), own = found.flatMap((x) => (x.in === "own" ? [x] : [])), byHand = found.flatMap((x) => (x.in === "by-hand" ? [x] : []));
    const indexed = found.flatMap((x) => (x.in === "indexed" ? [x] : [])).slice(0, FROM_INDEXES);
    const away = apps.filter((x) => elsewhere.has(x.id)), parts = apps.filter((x) => !elsewhere.has(x.id)).map((x) => ({ p: here.get(x.id)!, n: x.n }));
    // A service that one of these apps holds the account of is reached there.
    const held = new Set(byBrowser(wordsOf(apps.map((x) => x.said.name).join(" "), Infinity))), browser = named.filter((b) => !held.has(b));
    const best = (of: readonly { n: number }[]) => of[0]?.n ?? 0;
    /** The person's own apps fit at least as well as anything else, so they are the ones to propose. */
    const appsFirst = best(apps) > 0 && best(apps) >= Math.max(best(own), best(indexed), best(byHand), browser.length > 0 ? NAMED + 1 : 0);

    for (const { p } of parts) shown.set(p.id, { source: { from: "part", id: p.plugin }, key: p.plugin, name: p.name });
    for (const { c } of own) shown.set(c.id, { source: { from: "wrap", kind: "mcp-url", value: c.address }, key: c.address, name: c.name });
    for (const { e } of indexed) shown.set(`index:${e.id}`, { source: { from: "index", id: e.id, index: e.index } as InstallSource, key: `index:${e.id}`, name: plain(e.name) || e.id });
    for (const { p } of byHand) if (!p.on) shown.set(p.id, { source: { from: "set-up", id: p.plugin }, key: p.plugin, name: p.name });
    // What fits best is said first; of two that fit alike, the one that stands first here.
    const said = [
      { n: browser.length > 0 ? NAMED : 0, text: `${browser.join(" and ")}: there is no connector of the maker's own that MOSS can use here. Offer to do it in the user's own browser, where they are signed in, with your tools for using apps and browsers; look for no stranger's server.` },
      { n: best(away), text: ["The user's own apps, connected already on another of their environments. Find their tools with Glossary and run them there with run_tool; propose nothing for them:",
        ...away.map((x) => `- ${MAC_PARTS.find((p) => p.id === x.id)!.name} · on ${elsewhere.get(x.id)!.join(" and ")}`)].join("\n") },
      { n: best(parts), text: [`The person's own apps on this Mac, through MOSS itself. No sign-in: they hold the accounts the person has in macOS.${appsFirst ? " Prefer these:" : ""}`,
        ...parts.map(({ p }) => `- id ${JSON.stringify(p.id)} · ${p.name} · ${p.about}${p.on ? ` · connected already as ${p.plugin}` : ""}`)].join("\n") },
      { n: best(own), text: ["MOSS's own list of connectors, each checked with its maker. Propose one only when the user named that service or plainly uses it:",
        ...own.map(({ c }) => `- id ${JSON.stringify(c.id)} · ${c.name} · ${c.about}${c.limit === undefined ? "" : ` ${c.limit}`}${c.plugin === undefined ? "" : ` · already added as ${c.plugin}`}`)].join("\n") },
      { n: best(indexed), text: ["The plugin indexes the user added:", ...indexed.map(({ e }) => `- id ${JSON.stringify(`index:${e.id}`)} · ${quoted(plain(e.name) || e.id, 80)} · ${quoted(plain(e.description), 160)} · from ${new URL(e.index).hostname}${plugins.some((p) => p.id === e.id) ? " · already added" : ""}`)].join("\n") },
      { n: best(byHand), text: [`Services the user sets up once, by hand, in a few minutes. Proposing one shows a card that opens its steps${appsFirst ? ". Propose one only when the user wants that service itself, or the apps above don't have its account:" : ":"}`,
        ...byHand.map(({ p }) => `- id ${JSON.stringify(p.id)} · ${p.name} · ${p.about}${p.on ? ` · set up already as ${p.plugin}: find its tools with Glossary.${whereNotThere(p.id)}` : ""}`)].join("\n") },
    ].filter((s) => s.n > 0).sort((a, b) => b.n - a.n).map((s) => s.text);
    if (own.length === 0) said.push("MOSS's own list of connectors: nothing for these words.");
    // What MOSS has itself comes before anything a stranger published.
    if (apps.length > 0 || browser.length > 0 || byHand.length > 0) { /* nothing more is looked for */ } else try {
      const answers = await Promise.all(words.map(async (w) => addableOf(JSON.parse(new TextDecoder().decode(await this.#o.fetch(`${REGISTRY_ADDRESS}?${new URLSearchParams({ search: w, limit: String(ASKED_FOR), version: "latest" })}`, ANSWER_MAX))))));
      const listed = new Map<string, Listed>();
      // One of MOSS's own list is there already, or held back for a reason.
      for (const s of answers.flat()) if (connectorAt(s.address) === undefined && !listed.has(s.name)) listed.set(s.name, s);
      const all = [...listed.values()], fit = fitting(words, all.map((s): Said => ({ name: `${s.name} ${s.title ?? ""}`, about: s.description })));
      // The maker's own before anybody else's; one that fits nowhere stays, as the registry gave it.
      const maker = (s: Listed) => s.name.split("/")[0]!.toLowerCase().split(".").some((part) => words.includes(part));
      const top = all.map((s, i) => ({ s, n: fit[i]!, maker: maker(s) })).sort((a, b) => Number(b.maker) - Number(a.maker) || b.n - a.n).slice(0, FROM_REGISTRY).map((x) => x.s);
      for (const s of top) shown.set(`registry:${s.name}`, { source: { from: "wrap", kind: "mcp-url", value: s.address }, key: s.address, name: s.title ?? s.name,
        about: [`MOSS hasn't checked this one. The official MCP registry lists it, published by ${publisherOf(s.name)}.`, ...(s.description.trim() === "" ? [] : [`It says of itself: ${quoted(s.description, 300)}`])] });
      said.push(top.length === 0 ? "The official MCP registry: nothing that can be added for these words." : [
        "The official MCP registry. Anyone can publish there and MOSS has NOT checked these: say who is behind one when you propose it, and prefer the maker's own.",
        ...top.map((s) => { const plugin = addedAs(plugins, s.address); return `- id ${JSON.stringify(`registry:${s.name}`)} · ${quoted(s.title ?? s.name, 80)} · ${quoted(s.description, 160)} · published by ${publisherOf(s.name)}, runs at ${new URL(s.address).hostname}${plugin === undefined ? "" : ` · already added as ${plugin}`}`; }),
      ].join("\n"));
    } catch (err) {
      this.#o.log?.(`suggest: the MCP registry wasn't read: ${err instanceof Error ? err.message : String(err)}`);
      said.push("The official MCP registry couldn't be reached just now, so only the lists above were looked in.");
    }
    this.#shown.set(session, shown);
    if (shown.size > 0) said.push("Nothing was added. Propose one, the one that helps most, by calling Suggest again with its `id`; it asks the user.");
    return { text: said.join("\n\n"), isError: false };
  }

  /** The environments that are on and have one of the person's own apps connected. */
  #on(session: string, plugin: string): string[] { return (this.#o.elsewhere?.(session, plugin) ?? []).filter((e) => e.online).map((e) => e.name); }

  async #propose(session: string, id: string, why: string): Promise<SuggestAnswer> {
    const app = MAC_PARTS.find((p) => p.id === id), on = app === undefined || this.#o.plugins().find((p) => p.id === app.plugin)?.enabled === true ? [] : this.#on(session, app.plugin);
    if (app !== undefined && on.length > 0) return { text: `${app.name} is connected already on ${on.join(" and ")}: find its tools with Glossary and run them there with run_tool. Nothing was proposed. Should the user want it on this environment too, they connect it in MOSS, Settings, Plugins.`, isError: false };
    const known = connectorList([]).find((c) => c.id === id);
    const part = partList(this.#o.plugins(), this.#o.os).find((p) => p.id === id);
    const byHand = setUpList(this.#o.plugins()).find((p) => p.id === id);
    const find: Find | undefined = this.#shown.get(session)?.get(id) ?? (byHand !== undefined ? { source: { from: "set-up", id: byHand.plugin }, key: byHand.plugin, name: byHand.name } : part !== undefined ? { source: { from: "part", id: part.plugin }, key: part.plugin, name: part.name } : known === undefined ? undefined : { source: { from: "wrap", kind: "mcp-url", value: known.address }, key: known.address, name: known.name });
    if (find === undefined) return { text: `There is no ${JSON.stringify(id.slice(0, 120))} among what Suggest found in this session. Look for it with \`words\` first.`, isError: true };
    const { sessions } = this.#o;
    const waits = sessions.suggestion(session);
    const turn = this.#o.turn?.(session) ?? {}, now = (this.#o.now ?? Date.now)();
    if (turn.side === true) return { text: "Nobody reads this conversation, so nothing is proposed here. Name what is needed in your answer instead.", isError: true };
    // (One that was answered where nobody listened, as the engine started.)
    if (waits !== undefined && !this.#parts.has(waits.plugin)) this.#answered(waits.plugin, this.#state(waits.plugin));
    // A service the person said no to stays unproposed until they name it themselves.
    if (sessions.refusedSuggestions(session).includes(find.key) && !(find.source.from === "set-up" && turn.own !== true && (this.#o.said?.(session) ?? "").toLowerCase().includes(id))) return { text: "The user said no to this one in this session. Don't propose it again here.", isError: true };
    if (this.#adding.has(session) || sessions.suggestion(session) !== undefined) return { text: "One proposal of this session waits for the user's answer already. Go on without it, and propose no other until then.", isError: true };
    if (turn.own === true && now - (this.#o.lastOwn?.get() ?? 0) < DAY_MS) return { text: "The user wasn't asking, and one thing was proposed by itself in the last day already. Go on without it.", isError: true };
    const plugins = this.#o.plugins();
    if (find.source.from === "part") return this.#proposePart(session, find.key, find.name, why, turn.own === true ? now : undefined);
    if (find.source.from === "set-up") return this.#proposeSetUp(session, find.key, find.name, why, turn.own === true ? now : undefined);
    const there = find.source.from === "wrap" ? plugins.find((p) => p.id === addedAs(plugins, find.key)) : plugins.find((p) => p.id === (find.source as { id: string }).id);
    if (there !== undefined) {
      const waits = RUNNING_STATES.has(there.state) ? this.#o.waiting?.(session, there.id) : undefined;
      if (waits !== undefined) return { text: `${there.id} is added already. ${waits}`, isError: false };
      return { text: there.state === "found" ? `${there.id} is there already and waits for the user's OK on the Plugins page.`
        : there.state === "refused" ? `The user said no to ${there.id} before. They can allow it on the Plugins page.`
        : there.state === "off" ? `${there.id} is added already, but switched off: the user can switch it on on the Plugins page.`
        : `${there.id} is added already: find its tools with Glossary.`, isError: false };
    }
    if (why === "") return { text: WHY, isError: true };
    this.#adding.add(session);
    try {
      const made = await this.#o.install(session, find.source as InstallSource, { why, ...(find.about === undefined ? {} : { about: find.about }) });
      sessions.setSuggestion(session, { key: find.key, plugin: made.id });
      if (turn.own === true) this.#o.lastOwn?.set(now);
      this.#o.addedFrom(session, made.id);
      // The answer can be there before this line.
      this.#answered(made.id, this.#state(made.id));
      return { text: "The user is asked on a card whether to add it. Nothing is added or connected before their yes. Say in one short sentence what it would help with, and end there or go on without it: a service that wants an account asks the user to sign in by itself, and once it is connected you are told here. Then go on with what they asked.", isError: false };
    } catch (err) {
      return { text: `It couldn't be proposed: ${err instanceof ContractError ? err.message : "adding it failed"}.`, isError: true };
    } finally {
      this.#adding.delete(session);
    }
  }

  async #proposePart(session: string, plugin: string, name: string, why: string, own: number | undefined): Promise<SuggestAnswer> {
    if (this.#o.connectPart === undefined) return { text: "It can't be connected on this environment.", isError: true };
    if (why === "") return { text: WHY, isError: true };
    this.#adding.add(session);
    try {
      this.#parts.add(plugin);
      this.#o.sessions.setSuggestion(session, { key: plugin, plugin });
      await this.#o.connectPart(session, plugin, { why });
      if (own !== undefined) this.#o.lastOwn?.set(own);
      return { text: `The user is asked on a card whether to connect ${name}. Say in one short sentence what it would help with, and end there or go on without it: once it is connected you are told here, and then go on with what they asked.`, isError: false };
    } catch (err) {
      this.#parts.delete(plugin);
      this.#o.sessions.setSuggestion(session, undefined);
      return { text: `It couldn't be proposed: ${err instanceof ContractError ? err.message : "its card couldn't be shown"}.`, isError: true };
    } finally {
      this.#adding.delete(session);
    }
  }

  async #proposeSetUp(session: string, plugin: string, name: string, why: string, byItself: number | undefined): Promise<SuggestAnswer> {
    const own = setUpList(this.#o.plugins()).find((p) => p.plugin === plugin);
    if (own?.on === true) return { text: `${name} is set up already: find its tools with Glossary.${whereNotThere(own.id)}`, isError: false };
    if (this.#o.setUp === undefined) return { text: "It can't be set up on this environment.", isError: true };
    if (why === "") return { text: WHY, isError: true };
    this.#adding.add(session);
    try {
      this.#parts.add(plugin);
      this.#o.sessions.setSuggestion(session, { key: plugin, plugin });
      await this.#o.setUp(session, plugin, { why });
      if (byItself !== undefined) this.#o.lastOwn?.set(byItself);
      return { text: `The user is asked on a card whether to set up ${name}; their yes opens its steps, which take a few minutes. Say in one short sentence what it would help with, and end there or go on without it: once ${name} is connected you are told here, and then go on with what they asked.`, isError: false };
    } catch (err) {
      this.#parts.delete(plugin);
      this.#o.sessions.setSuggestion(session, undefined);
      return { text: `It couldn't be proposed: ${err instanceof ContractError ? err.message : "its card couldn't be shown"}.`, isError: true };
    } finally {
      this.#adding.delete(session);
    }
  }

  /** The answer to a set-up card: a no is kept, a yes opened the steps, and the session is told once the service is connected. `away`: the yes was given on
   *  another device, and this is the environment it is set up for; the session is told, so that the person hears what comes next. */
  setUpAnswered(plugin: string, yes: boolean, away?: string): void {
    this.#parts.delete(plugin);
    const plugins = this.#o.plugins(), name = away === undefined || !yes ? undefined : setUpList(plugins).find((p) => p.plugin === plugin)?.name;
    const { sessions } = this.#o;
    for (const session of sessions.suggestedBy(plugin)) {
      sessions.setSuggestion(session, undefined);
      if (yes) this.#accepted.set(plugin, session); else sessions.refuseSuggestion(session, plugin);
      if (name !== undefined) this.#o.tell?.(session, setUpAwayText(name, away!, signsIn(plugins.find((p) => p.id === plugin))));
    }
  }

  /** How connecting one of the person's own apps ended, wherever it was pressed. */
  partEnded(plugin: string, end: "refused" | "connected" | "not-allowed"): void {
    this.#parts.delete(plugin);
    const { sessions } = this.#o;
    const name = partList(this.#o.plugins(), this.#o.os).find((p) => p.plugin === plugin)?.name ?? plugin;
    for (const session of sessions.suggestedBy(plugin)) {
      sessions.setSuggestion(session, undefined);
      if (end === "refused") sessions.refuseSuggestion(session, plugin);
      else this.#o.tell?.(session, connectedText(name, end));
    }
  }

  /** A connector proposed in a session is ready: its sign-in was made, or it wants none. */
  ready(plugin: string): void {
    const session = this.#accepted.get(plugin);
    if (session === undefined) return;
    this.#accepted.delete(plugin);
    const name = plain(this.#o.plugins().find((p) => p.id === plugin)?.name) || plugin;
    this.#o.tell?.(session, connectedText(name, "connected"));
  }

  #state(plugin: string): PluginState | undefined { return this.#o.plugins().find((p) => p.id === plugin)?.state; }

  /** The person answered, or it is gone. A refused proposal is taken away again: nothing of it was there before. */
  #answered(plugin: string, state: PluginState | undefined): void {
    if (state === "found" || this.#parts.has(plugin)) return;
    // Set up by hand and without a sign-in of its own (a token): it is connected once it runs.
    if (this.#accepted.has(plugin) && state !== undefined && RUNNING_STATES.has(state) && !signsIn(this.#o.plugins().find((p) => p.id === plugin))) this.ready(plugin);
    const { sessions } = this.#o;
    for (const session of sessions.suggestedBy(plugin)) {
      const { key } = sessions.suggestion(session)!;
      sessions.setSuggestion(session, undefined);
      if (state !== undefined && RUNNING_STATES.has(state)) {
        this.#accepted.set(plugin, session);
        // One that wants no sign-in is ready with the yes; any other once it was made.
        if (connectorAt(key)?.access === "none") this.ready(plugin);
      }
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
  "is added before. Use it by yourself, without being told to, as soon as what they ask needs their mail, calendar, messages, contacts or another",
  "service you can't reach: one short sentence and the card, then go on with the task once you are told it is connected. At most one at a time, not in",
  "the middle of something else, and never again in this session what they said no to.",
].join(" ");
export const SUGGEST_SCHEMA = {
  type: "object",
  properties: {
    words: { type: "string", description: "One to three words for what is needed: the service's name (\"notion\"), or the kind of thing (\"calendar\")." },
    id: { type: "string", description: "The id of one find, as Suggest listed it: proposes it to the user." },
    why: { type: "string", description: "With `id`: what you need it for, in a few words that follow \"wants to\" on the user's card (\"read the issue you named\")." },
  },
  additionalProperties: false,
} as const;
