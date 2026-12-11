// A child of MOSS's own `moss` tree that asks for a process of its own with `host.programs`: the process key it runs
// under, and the fence it gets (its tree's staged folder, its own data and temp folders, any program, the tree's
// proxy). Pure: no process starts.
import { describe, expect, test } from "bun:test";
import { topPluginIdOf } from "@waifucave/moss-protocol";
import { hostProcessFence, hostProcessKey, pluginTempFolder } from "../daemon-host";

describe("a bundled child's own process", () => {
  test("is fenced with exec any, its own folders, and the moss tree's proxy", () => {
    const key = hostProcessKey("own", "moss/web");
    expect([key, topPluginIdOf("moss/web")]).toEqual(["own:moss/web", "moss"]);
    const tmp = pluginTempFolder("/home/m", key);
    const fence = hostProcessFence({
      mossHome: "/home/m", userHome: "/home/u", tree: "/home/m/run/bundled/moss", tmp, data: "/home/m/plugin-data/moss/web", key,
      reads: ["/home/m/run/guard"], outsideReads: [], helperReads: [], network: { proxyPort: 45123 }, execBun: "/home/m/bin/bun",
      programs: { read: [], write: [] },
    });
    expect([fence.exec, fence.tools, fence.network]).toEqual(["any", true, { proxyPort: 45123 }]);
    expect(fence.read).toContain("/home/m/run/bundled/moss");
    expect(fence.write).toEqual(["/home/m/plugin-data/moss/web", tmp]);
    // A host half without programs keeps its Bun alone and no forks.
    const plain = hostProcessFence({
      mossHome: "/home/m", userHome: "/home/u", tree: "/home/m/run/bundled/moss", tmp, data: "/home/m/plugin-data/moss/web", key,
      reads: [], outsideReads: [], helperReads: [], network: { proxyPort: 45123 }, execBun: "/home/m/bin/bun",
    });
    expect([plain.exec, plain.fork, plain.execs]).toEqual(["plugin", false, ["/home/m/bin/bun"]]);
  });
});
