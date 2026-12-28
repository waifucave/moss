// The linked Mac owns the device selection. Input is scoped to the same live connection as its pictures.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { SESSIONS_METHODS as M } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { MossConn, MossHandler } from "../ipc/moss";
import { handler } from "../rpc/handler";
import { isPhoneCaller } from "../rpc/phone-door";
import type { StreamEvent, StreamHub } from "../streams/hub";

const devices = z.object({
  tool: z.object({ kind: z.string() }),
  devices: z.array(z.object({ udid: z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i), state: z.string(), name: z.string().min(1).max(256), runtime: z.string().min(1).max(128) })),
});
const unavailable = () => new ContractError("refused", "Device preview isn’t available on this environment.");
interface Host {
  pluginId: string;
  hub: StreamHub;
  status(): Promise<unknown>;
  open(owner: string, udid: string): Promise<unknown>;
  close(owner: string): Promise<unknown>;
  input(owner: string, input: Record<string, unknown>): Promise<unknown>;
}
type Frame = { data?: string; ended?: true };

class SimulatorWatch {
  readonly id = "phone-" + randomUUID();
  readonly #chunks: Uint8Array[] = [];
  #stream: string | undefined;
  #waiting: ((value: Frame) => void) | undefined;
  #closed = false;
  #off: () => void = () => {};
  constructor(private readonly host: Host, private readonly conn: MossConn, private readonly udid: string) {}
  get viewer() { return { pluginId: this.host.pluginId, side: "ui" as const }; }

  async open(): Promise<void> {
    this.#off = this.host.hub.accept(this.viewer, "frames/" + this.id, (event) => this.#event(event));
    this.conn.follows.set(this.id, () => this.close());
    try {
      const result = await this.host.open(this.id, this.udid);
      if (this.#closed || !z.object({ kind: z.literal("streaming"), udid: z.literal(this.udid) }).safeParse(result).success) throw unavailable();
    } catch (e) { this.close(); throw e; }
  }

  #event(e: StreamEvent) {
    if (this.#closed) return;
    if (e.type === "opened") {
      if (this.#stream || e.meta["udid"] !== this.udid) { this.host.hub.cancel(e.id, this.viewer); return; }
      this.#stream = e.id;
    } else if (e.id === this.#stream) {
      if (e.type === "chunk") {
        this.#chunks.push(e.data);
        if (this.#waiting) this.#waiting(this.#take());
      } else if (e.type === "end" || e.type === "aborted") this.close();
    }
  }

  // The hub caps bytes in flight. Acknowledge only what has been taken for this phone.
  #take(): Frame {
    const data = Buffer.concat(this.#chunks.splice(0));
    if (this.#stream && data.length) this.host.hub.ack(this.#stream, this.viewer, data.length);
    return { data: data.toString("base64") };
  }

  async send(input: z.infer<typeof M.sessionSimulatorInput.params>["input"]) {
    if (this.#closed || !this.#stream) throw unavailable();
    const action = { ...input };
    if (action.kind === "tap") {
      action.x *= action.frameWidth; action.y *= action.frameHeight;
    } else if (action.kind === "swipe") {
      action.fromX *= action.frameWidth; action.toX *= action.frameWidth;
      action.fromY *= action.frameHeight; action.toY *= action.frameHeight;
    }
    const result = await this.host.input(this.id, action);
    if (!z.object({ ok: z.literal(true) }).safeParse(result).success) throw unavailable();
    return { ok: true as const };
  }

  read(): Promise<Frame> | Frame {
    if (this.#closed) return { ended: true };
    if (this.#waiting) throw new ContractError("conflict", "A picture is already on its way.");
    if (this.#chunks.length) return this.#take();
    return new Promise<Frame>((resolve) => {
      const timer = setTimeout(() => this.#waiting?.({}), 2_000);
      this.#waiting = (value) => { clearTimeout(timer); this.#waiting = undefined; resolve(value); };
    });
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true; this.#chunks.length = 0;
    this.conn.follows.delete(this.id);
    this.#off(); this.#waiting?.({ ended: true });
    void this.host.close(this.id).catch(() => undefined);
  }
}

export function phoneSimulatorMethods(forSession: (id: string) => Host | undefined): Record<string, MossHandler> {
  const watches = new WeakMap<MossConn, SimulatorWatch>();
  const check = (c: MossConn) => {
    if (c.role !== "remote" || !isPhoneCaller(c.caller) || !c.caller.device) throw unavailable();
  };
  const mine = (c: MossConn, watch: string) => {
    check(c);
    const current = watches.get(c);
    if (current?.id !== watch) throw unavailable();
    return current;
  };
  return {
    [M.sessionSimulators.name]: (c, raw) => handler(M.sessionSimulators, async ({ id }) => {
      check(c);
      const host = forSession(id);
      if (!host) return { devices: [] };
      const result = devices.safeParse(await host.status());
      if (!result.success || result.data.tool.kind !== "ready") return { devices: [] };
      return { devices: result.data.devices.filter((x) => x.state === "Booted").slice(0, 64).map(({ udid, name, runtime }) => ({ udid, name, runtime })) };
    })(raw, { caller: c.caller }),
    [M.sessionWatchSimulator.name]: (c, raw) => handler(M.sessionWatchSimulator, async ({ id, udid }) => {
      check(c);
      const host = forSession(id);
      if (!host) throw unavailable();
      watches.get(c)?.close();
      const next = new SimulatorWatch(host, c, udid);
      watches.set(c, next);
      await next.open();
      return { watch: next.id };
    })(raw, { caller: c.caller }),
    [M.sessionSimulatorFrames.name]: (c, raw) => handler(M.sessionSimulatorFrames, ({ watch }) => mine(c, watch).read())(raw, { caller: c.caller }),
    [M.sessionSimulatorInput.name]: (c, raw) => handler(M.sessionSimulatorInput, ({ watch, input }) => mine(c, watch).send(input))(raw, { caller: c.caller }),
    [M.sessionStopSimulator.name]: (c, raw) => handler(M.sessionStopSimulator, ({ watch }) => {
      mine(c, watch).close(); watches.delete(c); return { ok: true as const };
    })(raw, { caller: c.caller }),
  };
}
