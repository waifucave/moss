import { expect, test } from "bun:test";
import { MossEngine } from "../src/main/engine";
import { SealedFrames } from "../src/main/sealed";

test("a batch of plugin events asks for voice and setup once, with the last change included", async () => {
  const engine = new MossEngine(new SealedFrames("moss"));
  const reads: string[] = [];
  let version = 0;
  const client = {
    async request<T>(method: string): Promise<T> {
      reads.push(method);
      const replies: Record<string, unknown> = {
        "bot.records": { bots: [] }, "bot.summaries": { summaries: [] }, "activity.list": { activity: [] },
        "card.list": { cards: [] }, "card.placement": { placements: [] },
        "point.active.list": { points: [{ point: "moss.voice.modes", declaredBy: "sample" }] },
        "command.list": { commands: version === 40 ? [{ name: "talk", pluginId: "sample", hold: true }] : [] },
        "setup.state": { providers: [String(version)] },
      };
      return (replies[method] ?? {}) as T;
    },
  };
  engine.setConnection("connected");
  try {
    await engine.attach(client);
    reads.length = 0;
    // (The connection itself counts: another engine may answer now.)
    const before = engine.view().settingsRev ?? 0;
    for (let i = 0; i < 40; i++) {
      version++;
      engine.notification("core.event", { type: i % 2 ? "plugin_changed" : "plugin_point_changed" });
    }
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(engine.view().setup?.providers).toEqual(["40"]);
    expect(engine.view().talk?.ready).toBe(true);
    expect(engine.view().settingsRev).toBe(before + 40);
    expect(reads.length).toBe(3);
    expect(reads.sort()).toEqual(["command.list", "point.active.list", "setup.state"]);
    engine.notification("core.event", { type: "plugin_changed" });
    engine.setConnection("connecting");
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(reads).toHaveLength(3);
  } finally { engine.setConnection("connecting"); }
});
