// `others.look` and `others.take`. Looking reads the documented files once, at the person's press, and keeps nothing; taking reads them again and
// takes only what still is as it was shown. A connector, a skill, a command and an agent go through the same door as one the person adds by hand (`plugin.install`), each
// with an OK card of its own. The other agent's files are never changed.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TAKE_OVER_METHODS, type InstallSource, type NotTakenOver, type Os, type OtherAgent, type OtherAgentFound, type TakeOverItem } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { personReadRules } from "../fence/person-reads";
import { newStage } from "../registry/install-folder";
import { frontMatter } from "../registry/wrap";
import { handler, requireUser, type MethodHandler } from "../rpc/handler";
import { claudeConnectors, claudeSettings, codexRules, codexSettings, jsonOf, openCodeSettings, shown, type Connector, type Parts } from "./formats";
import { filesIn, readText, rulesIn, skillsIn } from "./files";
import { claudeAgent, codexAgent, commandPart, once, openCodeAgent, openCodeCommand, openCodeEntries, openCodeFile, skillHeldBack, type Described, type Part } from "./parts";
import { ruleWords } from "./words";

export interface TakeOverDeps {
  userHome: string;
  /** MOSS's own settings folder, for what a read rule would hold (`<home>/sdk`). */
  sdkHome: string;
  /** The person's own way of adding one; `asks`: a connector whose keys are to be asked for. */
  install(source: InstallSource, o: { asks: boolean }): Promise<{ card?: string }>;
  /** Where a command or an agent is written out before it is installed. */
  stagingDir: string;
  /** The names of the plugins made from something the person brought. */
  wrapped(): readonly string[];
  instructions(): Promise<string>;
  setInstructions(text: string): Promise<void>;
  reads(): readonly string[];
  /** The system the read rules are held on; default this one. */
  os?: Os;
  denyRead(rule: string): Promise<void>;
}

type Thing = { item: TakeOverItem; take(): Promise<{ card?: string }> };
interface Found { agent: OtherAgent; things: Thing[]; not: NotTakenOver[]; mode?: OtherAgentFound["mode"] }

const ORDER = { deny: 0, ask: 1, other: 2 } as const;
const INSTRUCTIONS_MAX = 64 * 1024;
const UNREAD = "The file couldn't be read, or is too long.";

export class TakeOver {
  constructor(private readonly o: TakeOverDeps) {}

  async look(): Promise<OtherAgentFound[]> {
    return (await this.#all()).filter((f) => f.things.length > 0 || f.not.length > 0 || f.mode !== undefined).map((f) => ({
      agent: f.agent, items: f.things.slice(0, 1000).map((t) => t.item), not: [...f.not].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]).slice(0, 1000), ...(f.mode === undefined ? {} : { mode: f.mode }),
    }));
  }

  async take(ids: readonly string[]): Promise<{ id: string; ok: boolean; card?: string; why?: string }[]> {
    const things = new Map((await this.#all()).flatMap((f) => f.things.map((t) => [t.item.id, t] as const)));
    const out = [];
    // One after another: two never write the same file at once.
    for (const id of new Set(ids)) {
      const t = things.get(id);
      if (t === undefined) { out.push({ id, ok: false, why: "It changed since you looked. Look again." }); continue; }
      try { out.push({ id, ok: true, ...(await t.take()) }); } catch (err) { out.push({ id, ok: false, why: err instanceof ContractError ? shown(err.message, 400) : "It couldn't be taken over." }); }
    }
    return out;
  }

  #thing(agent: OtherAgent, item: Omit<TakeOverItem, "id">, as: unknown, take: Thing["take"]): Thing {
    const id = `${agent}:${item.kind}:${createHash("sha256").update(JSON.stringify([item.name, as])).digest("hex").slice(0, 16)}`;
    return { item: { id, ...item }, take };
  }

  #connectors(agent: OtherAgent, list: readonly Connector[]): Thing[] {
    const here = new Set(this.o.wrapped());
    return list.map(({ name, server }) => this.#thing(agent, {
      kind: "connector", name: shown(name), about: server.type === "http" ? server.url.slice(0, 2000) : [server.command, ...server.args].join(" ").slice(0, 2000),
      ...((server.type === "http" ? server.headers : server.env) === undefined ? {} : { asksForKey: true as const }), ...(here.has(name) ? { here: true as const } : {}),
    }, server, () => this.o.install({ from: "wrap", kind: "mcp-config", value: JSON.stringify({ mcpServers: { [name]: server } }) }, { asks: true })));
  }

  async #instructions(agent: OtherAgent, paths: readonly string[], not: NotTakenOver[]): Promise<Thing[]> {
    for (const path of paths) {
      const r = await readText(path, INSTRUCTIONS_MAX);
      if (r === "unreadable") { not.push({ kind: "other", what: "Its instructions", why: "The file couldn't be read, or is too long." }); return []; }
      if (r === "none" || r.text.trim() === "") continue;
      const text = r.text.trim();
      const own = await this.o.instructions();
      const lines = text.split("\n").length;
      return [this.#thing(agent, { kind: "instructions", name: lines === 1 ? "Instructions, 1 line" : `Instructions, ${lines} lines`, about: shown(text.split("\n").find((l) => l.trim() !== "")!, 160), ...(own.includes(text) ? { here: true as const } : {}) }, text, async () => {
        const now = (await this.o.instructions()).trimEnd();
        if (now.includes(text)) return {};
        const next = now === "" ? `${text}\n` : `${now}\n\n${text}\n`;
        if (next.length > INSTRUCTIONS_MAX) throw new ContractError("invalid", "Your own instructions would become too long.");
        await this.o.setInstructions(next);
        return {};
      })];
    }
    return [];
  }

  /** The commands or agents of a folder: each written out as a file of MOSS's and added as if by hand, on an OK card of its own. */
  async #parts(agent: OtherAgent, kind: "command" | "agent", dir: string, end: string, deep: boolean, read: (text: string, path: string) => Part, not: NotTakenOver[]): Promise<Thing[]> {
    return this.#made(agent, kind, (await filesIn(dir, end, deep)).map((f) => (typeof f.read === "string" ? { name: f.path, why: UNREAD } : read(f.read.text, f.path))), not);
  }

  /** The same of OpenCode, which has them in files of several folders and among its settings. */
  async #openCode(kind: "command" | "agent", at: (...p: string[]) => string, not: NotTakenOver[]): Promise<Thing[]> {
    const agents = kind === "agent", all: Described[] = [], made: Part[] = [], set: Record<string, unknown>[] = [];
    for (const dir of agents ? ["agents", "agent", "modes", "mode"] : ["commands", "command"]) for (const f of await filesIn(at(dir), ".md", true)) {
      const d = typeof f.read === "string" ? undefined : openCodeFile(f.read.text, f.path);
      if (d === undefined) made.push({ name: f.path, why: UNREAD }); else all.push(d);
    }
    for (const file of ["opencode.json", "opencode.jsonc"]) {
      const r = await readText(at(file)), settings = typeof r === "string" ? undefined : jsonOf(r.text);
      if (settings === undefined) continue;
      set.push(settings);
      all.push(...openCodeEntries(settings, agents ? ["agents", "agent", "mode"] : ["commands", "command"], agents ? ["system", "prompt"] : ["template"]));
    }
    return this.#made("opencode", kind, [...made, ...once(all, agents ? (d) => openCodeAgent(d, set) : openCodeCommand)], not);
  }

  async #made(agent: OtherAgent, kind: "command" | "agent", parts: readonly Part[], not: NotTakenOver[]): Promise<Thing[]> {
    const here = new Set(this.o.wrapped()), out: Thing[] = [];
    for (const p of parts) {
      if ("why" in p) { not.push({ kind: "other", what: shown(`${kind === "command" ? "The command" : "The agent"} ${p.name}`), why: p.why }); continue; }
      const its = frontMatter(p.text).name ?? p.name;
      out.push(this.#thing(agent, { kind, name: shown(p.name), ...(p.description === undefined ? {} : { about: p.held === undefined ? shown(p.description, 300) : `${shown(p.description, 300).replace(/([^.!?:…])$/, "$1.")} ${shown(p.held, 1000)}` }), ...(here.has(its) ? { here: true as const } : {}) }, p.text, async () => {
        const stage = newStage(this.o.stagingDir);
        try {
          const folder = join(stage.dir, kind === "command" ? its : "agents"), file = join(folder, kind === "command" ? "SKILL.md" : "agent.md");
          await mkdir(folder, { mode: 0o700 });
          await writeFile(file, p.text, { mode: 0o600 });
          return await this.o.install({ from: "wrap", ...(kind === "command" ? { kind: "skill-folder" as const, value: folder } : { kind: "agent-file" as const, value: file }) }, { asks: false });
        } finally { stage.done(); }
      }));
    }
    return out;
  }

  async #skills(agent: OtherAgent, dirs: readonly string[], seen: Set<string>, not: NotTakenOver[]): Promise<Thing[]> {
    const here = new Set(this.o.wrapped());
    const out: Thing[] = [];
    for (const s of (await Promise.all(dirs.map(skillsIn))).flat()) {
      if (seen.has(s.folder)) continue;
      seen.add(s.folder);
      const fm = frontMatter(s.text);
      const name = fm.name ?? s.name;
      const why = skillHeldBack(s.text);
      if (why !== undefined) { not.push({ kind: "other", what: shown(`The skill ${name}`), why }); continue; }
      out.push(this.#thing(agent, { kind: "skill", name: shown(name), ...(fm.description ? { about: shown(fm.description, 300) } : {}), ...(here.has(name) ? { here: true as const } : {}) }, [s.folder, s.text], () => this.o.install({ from: "wrap", kind: "skill-folder", value: s.folder }, { asks: false })));
    }
    return out;
  }

  /** The read rules MOSS holds whole, on this system; the others stay with what isn't taken over. */
  #reads(agent: OtherAgent, rules: readonly string[], not: NotTakenOver[]): Thing[] {
    const now = new Set(this.o.reads());
    return [...new Set(rules)].flatMap((rule) => {
      const held = personReadRules({ user: [rule], userHome: this.o.userHome, sdkHome: this.o.sdkHome, ...(this.o.os === undefined ? {} : { os: this.o.os }) });
      // What a system says of all read rules at once (outside macOS: a plugin's own programs aren't held to them) is as true of one written under
      // Private files: only what it says of this rule counts here.
      if (held.held.length !== 1 || held.unmapped.length > 0 || held.partial.some((p) => p.why !== "plugins-unfenced")) { not.push({ kind: "deny", what: shown(ruleWords(rule)), why: "MOSS can't hold it whole on this system." }); return []; }
      return [this.#thing(agent, { kind: "rule", name: `Never read ${shown(rule.slice(5, -1), 180)}`, ...(now.has(rule) ? { here: true as const } : {}) }, rule, async () => { await this.o.denyRead(rule); return {}; })];
    });
  }

  async #all(): Promise<Found[]> {
    const at = (...p: string[]) => join(this.o.userHome, ...p);
    const seen = new Set<string>();
    const parts = async (path: string, read: (text: string) => Parts | undefined, what: string, not: NotTakenOver[]): Promise<Parts | undefined> => {
      const r = await readText(path);
      if (r === "none") return undefined;
      const p = r === "unreadable" ? undefined : read(r.text);
      if (p === undefined) not.push({ kind: "deny", what, why: "The file couldn't be read, so its rules and connectors aren't listed." });
      else not.push(...p.not);
      return p;
    };
    const found = async (agent: OtherAgent, files: { path: string; read(text: string): Parts | undefined; what: string }[], instructions: string[], skills: string[], more: (not: NotTakenOver[]) => Promise<Thing[]> = async () => []): Promise<Found> => {
      const not: NotTakenOver[] = [];
      const things = await this.#instructions(agent, instructions, not);
      let mode: Found["mode"];
      for (const f of files) {
        const p = await parts(f.path, f.read, f.what, not);
        if (p === undefined) continue;
        things.push(...this.#connectors(agent, p.connectors), ...this.#reads(agent, p.reads, not));
        mode = p.mode ?? mode;
      }
      const others = await more(not);
      things.push(...await this.#skills(agent, skills, seen, not), ...others);
      return { agent, things, not, ...(mode === undefined ? {} : { mode }) };
    };
    return [
      await found("claude-code", [
        { path: at(".claude", "settings.json"), read: claudeSettings, what: "Claude Code's settings" },
        { path: at(".claude.json"), read: claudeConnectors, what: "Claude Code's connectors" },
      ], [at(".claude", "CLAUDE.md")], [at(".claude", "skills")], async (not) => [
        ...await this.#parts("claude-code", "command", at(".claude", "commands"), ".md", true, commandPart, not),
        ...await this.#parts("claude-code", "agent", at(".claude", "agents"), ".md", true, claudeAgent, not),
      ]),
      await found("codex", [{ path: at(".codex", "config.toml"), read: codexSettings, what: "Codex's settings" }], [at(".codex", "AGENTS.override.md"), at(".codex", "AGENTS.md")], [at(".agents", "skills")], async (not) => {
        const files = await rulesIn(at(".codex", "rules"));
        not.push(...codexRules(files.flatMap((f) => (typeof f === "string" ? [] : [f.text]))));
        if (files.includes("unreadable")) not.push({ kind: "deny", what: "A rules file of Codex", why: "The file couldn't be read, so its rules aren't listed." });
        return [
          ...await this.#parts("codex", "command", at(".codex", "prompts"), ".md", false, commandPart, not),
          ...await this.#parts("codex", "agent", at(".codex", "agents"), ".toml", false, codexAgent, not),
        ];
      }),
      await found("opencode", ["opencode.json", "opencode.jsonc"].map((f) => ({ path: at(".config", "opencode", f), read: openCodeSettings, what: "OpenCode's settings" })), [at(".config", "opencode", "AGENTS.md")], [at(".config", "opencode", "skills")], async (not) => [
        ...await this.#openCode("command", (...p) => at(".config", "opencode", ...p), not), ...await this.#openCode("agent", (...p) => at(".config", "opencode", ...p), not),
      ]),
    ];
  }
}

export function takeOverMethods(takeOver: () => TakeOver | undefined): Record<string, MethodHandler> {
  const M = TAKE_OVER_METHODS;
  const own = () => { const t = takeOver(); if (t === undefined) throw new ContractError("busy", "This environment is still starting."); return t; };
  return {
    [M.takeOverLook.name]: handler(M.takeOverLook, async (_p, ctx) => { requireUser(ctx, "look for another agent's settings"); return { found: await own().look() }; }),
    [M.takeOverTake.name]: handler(M.takeOverTake, async ({ ids }, ctx) => { requireUser(ctx, "take over another agent's settings"); return { done: await own().take(ids) }; }),
  };
}
