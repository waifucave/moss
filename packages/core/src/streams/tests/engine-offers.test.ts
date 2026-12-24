// An engine offer names one check: the capability a plugin's OK granted, or `allows`, the feature's own (a program a host half
// started: only that host half opens its streams). And a writer's `end` may carry a small plain-JSON detail that the reader's
// `end` event carries.
import { describe, expect, test } from "bun:test";
import { openFromEngine, STREAM_META_MAX_BYTES, type StreamsTransport } from "@waifucave/moss-plugin-sdk";
import { ContractError } from "../../contracts/common";
import type { ApiCallContext } from "../../plugin-host/api/router";
import { streamsApi } from "../api";
import { ENGINE, StreamHub, type StreamEvent } from "../hub";

const ctxOf = (o: { pluginId: string; process: "own" | "shared" | "ui"; granted?: string[] }): ApiCallContext =>
  ({ pluginId: o.pluginId, process: o.process, caller: { kind: "user", client: "app" }, record: { granted: o.granted ?? [] } as never, path: "streams.fromEngine" as never });

describe("an engine offer's check", () => {
  test("an offer names exactly one of a capability and an allows check", () => {
    const hub = new StreamHub();
    expect(() => hub.offer({ prefix: "both/", capability: "x", allows: () => true })).toThrow(/never both and never neither/);
    expect(() => hub.offer({ prefix: "neither/" })).toThrow(/never both and never neither/);
    hub.offer({ prefix: "cap/", capability: "x" });
    hub.offer({ prefix: "own/", allows: () => true });
    expect(hub.offerFor("own/1/out")?.rest).toBe("1/out");
  });

  test("allows decides each open from who asks and the rest of the name: the owner opens it, a component and another plugin are refused, and a capability grants nothing there", () => {
    const hub = new StreamHub();
    const asked: string[] = [];
    hub.offer({
      prefix: "mine/",
      allows: (who, rest) => {
        asked.push(`${who.pluginId}/${who.side}/${rest}`);
        return who.pluginId === "owner" && who.side === "own" && rest === "run1/out";
      },
      from: (who, _rest, listener) => hub.openFromEngine({ ...who, listener }, "mine/run1/out").stop,
    });
    const api = streamsApi({ hub });
    const heard: StreamEvent[] = [];
    const open = (ctx: ApiCallContext, name = "mine/run1/out") => () => api["streams.fromEngine"]!(ctx, [name, {}, (e: StreamEvent) => heard.push(e)]);
    // Another plugin, the plugin's own component, and a host half in another process of the plugin are refused, whatever they were granted.
    expect(open(ctxOf({ pluginId: "intruder", process: "own", granted: ["mine", "x"] }))).toThrow(/isn't open to this caller/);
    expect(open(ctxOf({ pluginId: "owner", process: "ui" }))).toThrow(/isn't open to this caller/);
    expect(open(ctxOf({ pluginId: "owner", process: "shared" }))).toThrow(/isn't open to this caller/);
    // A name the offer doesn't allow is refused for its owner too.
    expect(open(ctxOf({ pluginId: "owner", process: "own" }), "mine/run2/out")).toThrow(/isn't open to this caller/);
    expect(heard).toEqual([]);
    expect(hub.size).toBe(0);
    // The owner's host half opens it.
    const stop = open(ctxOf({ pluginId: "owner", process: "own" }))() as () => void;
    expect(heard[0]).toMatchObject({ type: "opened" });
    expect(hub.size).toBe(1);
    stop();
    expect(asked).toContain("owner/own/run1/out");
  });

  test("an offer with a capability is still checked against the plugin's granted list", () => {
    const hub = new StreamHub();
    hub.offer({ prefix: "cap/", capability: "cap.read", from: (who, _rest, listener) => hub.openFromEngine({ ...who, listener }, "cap/x").stop });
    const api = streamsApi({ hub });
    expect(() => api["streams.fromEngine"]!(ctxOf({ pluginId: "p", process: "own" }), ["cap/x", {}, () => {}])).toThrow(/holds cap.read/);
    expect(() => api["streams.fromEngine"]!(ctxOf({ pluginId: "p", process: "own", granted: ["cap.read"] }), ["cap/x", {}, () => {}])).not.toThrow();
  });
});

describe("a writer's end carries a detail", () => {
  const rig = () => {
    const hub = new StreamHub();
    const heard: StreamEvent[] = [];
    const s = hub.openFromEngine({ pluginId: "p", side: "own", listener: (e) => heard.push(e) }, "d/one");
    return { hub, heard, id: s.id };
  };

  test("the reader's end event holds the detail the writer gave it, after the last piece; an end without one has none", async () => {
    const { hub, heard, id } = rig();
    await hub.write(id, ENGINE, new Uint8Array([1, 2, 3]));
    hub.end(id, ENGINE, { code: 0, signal: null });
    expect(heard.map((e) => e.type)).toEqual(["opened", "chunk", "end"]);
    expect(heard[2]).toEqual({ type: "end", id, detail: { code: 0, signal: null } });
    const plain = rig();
    plain.hub.end(plain.id, ENGINE);
    expect(plain.heard[1]).toEqual({ type: "end", id: plain.id });
  });

  test("a detail is plain JSON of at most STREAM_META_MAX_BYTES, like a meta; a refused one leaves the stream open to be ended", () => {
    const { hub, heard, id } = rig();
    const code = (f: () => void) => { try { f(); return "ok"; } catch (e) { return (e as ContractError).code; } };
    expect(code(() => hub.end(id, ENGINE, { big: "x".repeat(STREAM_META_MAX_BYTES) }))).toBe("invalid");
    expect(code(() => hub.end(id, ENGINE, [1, 2]))).toBe("invalid");
    expect(code(() => hub.end(id, ENGINE, "text"))).toBe("invalid");
    expect(hub.has(id)).toBe(true);
    hub.end(id, ENGINE, { why: "done" });
    expect(heard[heard.length - 1]).toEqual({ type: "end", id, detail: { why: "done" } });
  });

  test("a writer through streams.end gives its detail as the call's second argument", () => {
    const hub = new StreamHub();
    const api = streamsApi({ hub });
    const heard: StreamEvent[] = [];
    hub.accept({ pluginId: "p", side: "ui" }, "d/two", (e) => heard.push(e));
    let id = "";
    hub.open({ pluginId: "p", side: "own" }, "d/two", {}, (e) => { if (e.type === "open") id = e.id; });
    api["streams.end"]!(ctxOf({ pluginId: "p", process: "own" }), [id, { n: 1 }]);
    expect(heard.at(-1)).toEqual({ type: "end", id, detail: { n: 1 } });
  });

  test("the SDK's reader hands the plugin the detail through its event callback, and its stream still ends cleanly", async () => {
    const hub = new StreamHub();
    const api = streamsApi({ hub });
    hub.offer({
      prefix: "d/", allows: () => true,
      from: (who, _rest, listener) => {
        const s = hub.openFromEngine({ ...who, listener }, "d/x");
        void hub.write(s.id, ENGINE, new Uint8Array([9, 8, 7])).then(() => hub.end(s.id, ENGINE, { code: 3, signal: null }));
        return s.stop;
      },
    });
    const ctx = ctxOf({ pluginId: "p", process: "own" });
    const t: StreamsTransport = {
      call: async (path, args) => {
        if (path === "streams.ack") return undefined;
        throw new Error(`unexpected ${path} ${JSON.stringify(args)}`);
      },
      watch: (path, args) => {
        const stop = api[path as "streams.fromEngine"]!(ctx, args) as () => void;
        return { opened: Promise.resolve(), ended: new Promise<string>(() => {}), stop };
      },
    };
    const seen: StreamEvent[] = [];
    const stream = await openFromEngine(t, "d/x", {}, (e) => seen.push(e as StreamEvent));
    const reader = stream.getReader();
    const first = await reader.read();
    expect(Array.from(first.value ?? [])).toEqual([9, 8, 7]);
    expect((await reader.read()).done).toBe(true);
    expect(seen.find((e) => e.type === "end")).toMatchObject({ detail: { code: 3, signal: null } });
  });
});

describe("a component's stream to a host half that isn't up", () => {
  const rig = (startHost?: (id: string) => Promise<boolean>) => {
    const hub = new StreamHub();
    const api = streamsApi({ hub, ...(startHost === undefined ? {} : { startHost }) });
    const heard: StreamEvent[] = [];
    const open = async (process: "ui" | "own" = "ui") => await (api["streams.open"]!(ctxOf({ pluginId: "p", process }), ["panel", { meta: { n: 1 } }, (e: StreamEvent) => heard.push(e)]) as Promise<() => void> | (() => void));
    return { hub, heard, open };
  };
  const failure = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as ContractError).code; } };

  test("it starts the host half and reaches it, also when the half accepts a moment after its start", async () => {
    for (const late of [false, true]) {
      const got: StreamEvent[] = [];
      const started: string[] = [];
      const r = rig(async (id) => {
        started.push(id);
        const accept = () => void r.hub.accept({ pluginId: "p", side: "moss" }, "panel", (e) => got.push(e));
        if (late) setTimeout(accept, 20); else accept();
        return true;
      });
      expect(typeof (await r.open())).toBe("function");
      expect(started).toEqual(["p"]);
      expect(got[0]).toMatchObject({ type: "opened", meta: { n: 1 } });
      expect(r.heard[0]?.type).toBe("open");
    }
  });

  test("one that accepts already is reached with no start; one that runs and accepts nothing is refused at once; a failed start says its own reason", async () => {
    let starts = 0;
    const up = rig(async () => { starts++; return false; });
    up.hub.accept({ pluginId: "p", side: "moss" }, "panel", () => {});
    expect(typeof (await up.open())).toBe("function");
    expect(starts).toBe(0);
    const t0 = Date.now();
    expect(await failure(rig(async () => false).open())).toBe("not_found");
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(await failure(rig(async () => { throw new ContractError("plugin_stopped", "it stopped"); }).open())).toBe("plugin_stopped");
  });

  test("a host half's own stream to a component starts nothing", async () => {
    let starts = 0;
    const r = rig(async () => { starts++; return true; });
    expect(await failure(r.open("own"))).toBe("not_found");
    expect(starts).toBe(0);
  });
});
