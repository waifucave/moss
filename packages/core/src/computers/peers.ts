// The computers over the link (spec §9.1, §8.2): which ones are online, and what each says about itself. When a link
// comes up, each side sends `computer.hello`: its name, OS, display, installed agents and level, and where its part of
// the tree lives (its home folder's real path, the bots it runs). The registry and the tree take the rest from there:
// a computer whose link is down is offline, and answers "computer offline" at once (§9.1).
//
// The computers and their names come only from the device list (lane H's `DeviceRegistry`, `computer` on each record
// that runs moss-core); a hello from a device that isn't on it is ignored, and a revoked device leaves the tree at
// once. `computer.hello` is lane J's addition to the protocol (requested of lane B).
import { z } from "zod";
import { ComputerName, FencingToken, isComputerOs, Level, Os, SignedCardAnswer, levelAbove, type ComputerView } from "@waifucave/moss-protocol";
import { checkActFence, fenceParam, type ActFence } from "../tree/fencing";
import { utf16 } from "@waifucave/moss-protocol";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import type { CallCardRenderer } from "../contracts/approval-broker";
import { needsAnswer, withAnswer, type AnswerAsker } from "../tree/judge";
import { offlineAs } from "../tree/remote";
import type { DeviceRecord, DeviceRegistry } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import type { TreeComputer, TreeDirectory } from "../tree/tree";
import { computerKindOf } from "./environment-kind";
import type { CoreComputerRegistry } from "./registry";

/** Where a computer's part of the tree lives. */
export const TreeRoots = z.object({
  home: utf16(4096, 1),
  botsRoot: utf16(4096, 1).optional(),
  os: Os,
  /** The bots this computer runs (`bots/<bot>/` lives here), by id. */
  bots: z.array(utf16(256, 1)).max(1024).optional(),
});
export type TreeRoots = z.infer<typeof TreeRoots>;

export const ComputerHello = z.object({
  name: ComputerName,
  os: Os,
  hasDisplay: z.boolean(),
  /** What kind of environment the sender is (`environment-kind.ts`): `desktop` or `headless`. Optional and a plain string: an older
   *  computer sends none and reads as unknown; a value this engine doesn't know (a later release's) is taken as none, never as a
   *  hello that fails. */
  kind: utf16(32, 1).optional(),
  agents: z.array(utf16(128)).max(64),
  level: Level,
  codingStart: Level.optional(),
  botLevel: Level.optional(),
  tree: TreeRoots,
  /** The local MCP servers ticked on this computer (`mcp-ticks.ts`): the `computer` field's list (J-M2). */
  mcpServers: z.array(utf16(256, 1)).max(1024).optional(),
  /** The sender holds nothing yet from the receiver (it restarted), so it asks for the receiver's hello back: one
   *  hello, sent without this. An older computer drops the field and answers nothing, as before. */
  reply: z.literal(true).optional(),
});
export type ComputerHello = z.infer<typeof ComputerHello>;

/** How often a peer's `reply: true` hello is answered again on one link (the first after a link-up always is). */
export const REPLY_EVERY_MS = 5_000;

const SetLevelParams =z.object({ level: Level, answer: SignedCardAnswer.optional(), fence: FencingToken.optional() });

export interface ComputerPeersOptions {
  registry: CoreComputerRegistry;
  /** This computer's fencing token on the level changes it asks, and its guard for the ones asked of it. */
  fence?: ActFence;
  transport: LinkTransport;
  /** This computer's part of the tree. */
  roots: () => TreeRoots;
  /** The local MCP servers ticked here, for the hello. */
  mcpServers?: () => readonly string[];
  /** The device list: the only source of the computers in the tree and their names (review minor 1). */
  devices: DeviceRegistry;
  /** Which computer runs a bot, from lane D's registry (review S2). Left out, the hellos say, and a bot that two
   *  computers claim is refused rather than guessed. */
  placement?: (bot: string) => string | undefined;
  /** This computer's own card for a call, which a raise from another computer must answer (review N1). */
  render?: CallCardRenderer;
  /** Shows the user another computer's card for a raise, and gives back their signed answer (R1). */
  ask?: AnswerAsker;
  /** `KeptThere.carry`, once the sessions are up. */
  carry?(computer: string, method: string, params: Record<string, unknown>, older: () => Promise<unknown>): Promise<unknown> | undefined;
  log?: (line: string) => void;
}

export class ComputerPeers {
  readonly #o: ComputerPeersOptions;
  readonly #botLevels = new Map<string, Level>();
  readonly #codingStarts = new Map<string, Level>();
  readonly #roots = new Map<string, TreeRoots>();
  /** Each computer's ticked local MCP servers, from its last hello (kept while it is off, as its roots are). */
  readonly #mcp = new Map<string, readonly string[]>();
  readonly #off: Unsubscribe[] = [];
  readonly #helloed = new Listeners<string>();
  /** When this computer last answered a peer's `reply: true` hello; cleared when that peer's link comes up. */
  readonly #replied = new Map<string, number>();
  #lastSelf = "";

  constructor(opts: ComputerPeersOptions) {
    this.#o = opts;
    const { registry, transport, devices } = opts;
    for (const d of devices.list()) this.#fromDevice(d);
    this.#off.push(devices.watch((change) => {
      if (change.type === "revoked") {
        const c = registry.byDevice(change.id);
        if (c) registry.remove(c.name);
        this.#botLevels.delete(change.id);
        this.#codingStarts.delete(change.id);
        this.#roots.delete(change.id);
        this.#mcp.delete(change.id);
        return;
      }
      this.#fromDevice(change.device);
    }));
    this.#off.push(transport.onNotify("computer.hello", (params, from) => this.#hello(params, from)));
    // Levels per computer (J-M2): another computer asks this one to change its own level. A lowering applies; a raise
    // needs the user's answer signed for this computer's own card, which the caller is told to show.
    this.#off.push(transport.handle("computer.setLevel", (raw, from) => this.levelAsked(raw, from)));
    registry.setRemoteLevel((name, level, answer) => {
      const c = registry.get(name);
      if (!c) return Promise.reject(new ContractError("not_found", `no environment ${name}`));
      // A level is the user's to change (the app's computer.setLevel), so the card is the user's own.
      return withAnswer(answer ? undefined : opts.ask, { as: { kind: "user", client: "app" }, origin: "user" }, async (a) => {
        const params = { level, ...fenceParam(opts.fence), ...((a ?? answer) ? { answer: a ?? answer } : {}) };
        const older = async (): Promise<unknown> => { try { return await (await transport.connect(c.device)).request("computer.setLevel", params); } catch (e) { throw offlineAs(c.name, e); } };
        await (opts.carry?.(c.name, "computer.setLevel", params, older) ?? older());
      });
    });
    this.#off.push(transport.watch((view) => {
      const c = registry.byDevice(view.peer);
      if (c) {
        registry.setOnline(c.name, view.up);
        if (view.path) registry.update(c.name, { link: view.path === "lan" ? "lan" : view.path === "relay" ? "relay" : "direct" });
      }
      if (view.up) {
        this.#replied.delete(view.peer);
        this.#sendHello(view.peer);
      }
    }));
    // A change to this computer's own entry (its level, a rename, an agent) goes to every computer online.
    this.#off.push(registry.watch((change) => {
      if (change.type !== "computer" || change.computer.name !== registry.self().name) return;
      const now = JSON.stringify(this.#hello_());
      if (now === this.#lastSelf) return;
      this.#lastSelf = now;
      for (const v of transport.links()) if (v.up) this.#sendHello(v.peer);
    }));
    for (const v of transport.links()) {
      const c = registry.byDevice(v.peer);
      if (c) registry.setOnline(c.name, v.up);
      if (v.up) this.#sendHello(v.peer);
    }
  }

  /** Another of the person's environments changes this one's level: by the one door, or an older one's own request. */
  async levelAsked(raw: unknown, from: string): Promise<{ applied: true }> {
    const opts = this.#o, { registry, devices } = opts;
    if (!(devices.get(from)?.runsCore && devices.get(from)?.revokedAt === undefined)) throw new ContractError("refused", "this environment isn't paired with yours");
    const p = SetLevelParams.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", "computer.setLevel takes a level");
    checkActFence(opts.fence, p.data.fence, "computer.setLevel", from);
    const self = registry.self();
    if (levelAbove(p.data.level, self.level) && !p.data.answer) {
      throw needsAnswer(self.name, "computer.setLevel", { name: self.name, level: p.data.level }, opts.render, `raising ${self.name}'s level takes the user's answer`);
    }
    await registry.setLevel(self.name, p.data.level, p.data.answer ? { via: "signed", answer: p.data.answer } : undefined);
    return { applied: true };
  }

  /** Where another computer's part of the tree lives, from its hello. */
  roots(device: string): TreeRoots | undefined {
    const r = this.#roots.get(device);
    return r ? structuredClone(r) : undefined;
  }

  /** The local MCP servers another computer said it runs, in its last hello. */
  mcpServers(device: string): readonly string[] {
    return this.#mcp.get(device) ?? [];
  }

  /** Sends this computer's hello again to every computer online (its MCP ticks changed). */
  announce(): void {
    for (const v of this.#o.transport.links()) if (v.up) this.#sendHello(v.peer);
  }

  /** Once per hello received, with the device that sent it (tests wait on it). */
  onHello(fn: (device: string) => void): Unsubscribe {
    return this.#helloed.add(fn);
  }

  /** The starting choice last reported by the environment that will host a new coding session. */
  codingStart(name: string): Level | undefined {
    const c = this.#o.registry.get(name);
    if (!c) return undefined;
    return c.link === "self" ? this.#o.registry.codingStart() : this.#codingStarts.get(c.device) ?? c.level;
  }

  /** The tree sees the remote bot choice only if that engine explicitly supplied it. */
  directory(): TreeDirectory {
    const registry = this.#o.registry;
    const toTree = (v: ComputerView): TreeComputer => {
      const self = v.name === registry.self().name;
      const r = self ? this.#o.roots() : this.#roots.get(v.device);
      const botLevel = self ? registry.effectiveBotLevel() : this.#botLevels.get(v.device);
      return {
        name: v.name, aliases: v.aliases, online: v.state === "online", level: v.level, device: v.device, ...(botLevel === undefined ? {} : { botLevel }),
        ...(computerKindOf(v.kind) === undefined ? {} : { kind: computerKindOf(v.kind)! }),
        ...(r ? { home: r.home, os: r.os, ...(r.botsRoot === undefined ? {} : { botsRoot: r.botsRoot }) } : {}),
      };
    };
    return {
      self: () => registry.self().name,
      get: (nameOrAlias) => {
        const v = registry.get(nameOrAlias);
        return v ? toTree(v) : undefined;
      },
      byDevice: (device) => {
        const v = registry.byDevice(device);
        return v ? toTree(v) : undefined;
      },
    };
  }

  /** Which computer runs `bot`: this one if its own roots say so, else the one whose hello lists it. */
  botComputer(bot: string): string | undefined {
    const registry = this.#o.registry;
    if (this.#o.placement) return this.#o.placement(bot);
    const claims = new Set<string>();
    if (this.#o.roots().bots?.includes(bot)) claims.add(registry.self().name);
    for (const [device, r] of this.#roots) {
      const name = registry.byDevice(device)?.name;
      if (name !== undefined && r.bots?.includes(bot)) claims.add(name);
    }
    if (claims.size > 1) {
      throw new ContractError("conflict", `${[...claims].join(" and ")} each say they run ${bot}; its folder waits until only one does`, { bot, computers: [...claims] });
    }
    return claims.values().next().value;
  }


  close(): void {
    for (const off of this.#off.splice(0)) off();
  }

  #hello_(): ComputerHello {
    const self = this.#o.registry.self();
    const mcp = this.#o.mcpServers?.();
    const kind = computerKindOf(self.kind);
    return { name: self.name, os: self.os, hasDisplay: self.hasDisplay, ...(kind === undefined ? {} : { kind }), agents: self.agents, level: self.level, codingStart: this.#o.registry.codingStart(), botLevel: this.#o.registry.effectiveBotLevel(), tree: this.#o.roots(), ...(mcp === undefined ? {} : { mcpServers: [...mcp].slice(0, 1024) }) };
  }

  /** This computer's hello to `device`. Asks for that computer's own back while nothing of its hello is held here:
   *  its hello on its link coming up can arrive before this listens (a notify with no listener is dropped), and it
   *  sends none again on its own, so a restarted computer would never learn where the other's tree is. A reply never
   *  asks, so two computers never loop. */
  #sendHello(device: string, o: { answering?: boolean } = {}): void {
    const hello: ComputerHello = { ...this.#hello_(), ...(o.answering !== true && !this.#roots.has(device) ? { reply: true as const } : {}) };
    void this.#o.transport.connect(device).then((link) => link.notify("computer.hello", hello, { priority: "control" }), () => {});
  }

  #hello(params: unknown, from: string): void {
    const parsed = ComputerHello.safeParse(params);
    if (!parsed.success) {
      this.#o.log?.(`computers: a hello from ${from} didn't parse: ${parsed.error.issues[0]?.message}`);
      return;
    }
    const h = parsed.data;
    const { registry } = this.#o;
    const c = registry.byDevice(from);
    if (!c) {
      // A device the list doesn't know as a computer never joins the tree from its own word, nor names itself.
      this.#o.log?.(`computers: a hello from ${from}, which isn't a paired environment, was ignored`);
      return;
    }
    this.#codingStarts.set(from, h.codingStart ?? h.level);
    if (h.botLevel === undefined) this.#botLevels.delete(from);
    else this.#botLevels.set(from, h.botLevel);
    this.#roots.set(from, h.tree);
    this.#mcp.set(from, h.mcpServers ?? []);
    const up = this.#o.transport.links().find((v) => v.peer === from)?.up ?? true;
    // Its kind as it said it; none (an older computer, or a value this engine doesn't know) is unknown, never kept from before.
    registry.update(c.name, { os: h.os, hasDisplay: h.hasDisplay, kind: computerKindOf(h.kind), agents: h.agents, level: h.level });
    registry.setOnline(registry.byDevice(from)!.name, up);
    // Asked for this computer's hello back (the sender restarted): one, which asks nothing in turn. A paired computer
    // only gets what every online computer is sent anyway.
    // At most one reply per link-up, and then one per REPLY_EVERY_MS: a peer can't make this computer answer in a loop.
    if (h.reply === true && up) {
      const now = Date.now();
      const last = this.#replied.get(from);
      if (last === undefined || now - last >= REPLY_EVERY_MS) {
        this.#replied.set(from, now);
        this.#sendHello(from, { answering: true });
      }
    }
    this.#helloed.emit(from);
  }

  /** A device on the list that runs moss-core is a computer in the tree, offline until its link comes up. */
  #fromDevice(d: DeviceRecord): void {
    const { registry } = this.#o;
    if (!d.runsCore || d.revokedAt !== undefined || d.id === registry.self().device) return;
    const name = d.computer ?? d.name;
    const known = registry.byDevice(d.id);
    if (known) {
      if (known.name !== name) void registry.rename(known.name, name).catch((e) => this.#o.log?.(`computers: ${known.name} can't be renamed ${name}: ${(e as Error).message}`));
      return;
    }
    const up = this.#o.transport.links().find((v) => v.peer === d.id)?.up ?? false;
    try {
      registry.add({ name, device: d.id, ...(d.os && isComputerOs(d.os) ? { os: d.os } : {}), ...(d.hasDisplay === undefined ? {} : { hasDisplay: d.hasDisplay }), state: up ? "online" : "offline" });
    } catch (e) {
      this.#o.log?.(`computers: device ${d.id} can't join the tree as ${name}: ${(e as Error).message}`);
    }
  }
}
