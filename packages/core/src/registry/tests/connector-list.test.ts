// The connectors MOSS knows by itself: what each entry has to say, and what is offered.
import { PLUGINS_METHODS } from "@waifucave/moss-protocol";
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { CONNECTOR_PICTURES } from "../connector-pictures";
import { join } from "node:path";
import { beforePluginsOpen } from "../../plugin-host/registry-methods";
import { byBrowser, CONNECTORS, connectorAt, connectorList, MAC_PARTS, partList, setUpList } from "../connector-list";

describe("the connectors MOSS knows", () => {
  test("each has the maker's https address and page, one sentence of what it is for, and the day the page was read; no two are the same", () => {
    for (const c of CONNECTORS) {
      expect([c.id, new URL(c.address).protocol, new URL(c.docs).protocol]).toEqual([c.id, "https:", "https:"]);
      expect([c.id, /^[A-Z][^.]*(\.(com|do))?[^.]*\.$/.test(c.about)]).toEqual([c.id, true]);
      expect([c.id, /^\d{4}-\d{2}-\d{2}$/.test(c.read)]).toEqual([c.id, true]);
    }
    for (const of of [(c: typeof CONNECTORS[number]) => c.id, (c: typeof CONNECTORS[number]) => c.address, (c: typeof CONNECTORS[number]) => c.name]) expect(new Set(CONNECTORS.map(of)).size).toBe(CONNECTORS.length);
  });

  test("the makers' own are in it; one whose maker doesn't let MOSS in yet isn't offered", () => {
    expect(CONNECTORS).toHaveLength(47);
    const offered = connectorList([]).map((c) => c.id);
    expect(CONNECTORS.filter((c) => !offered.includes(c.id)).map((c) => c.id)).toEqual(["calendly", "zapier", "dropbox", "paypal", "replicate"]);
    expect(JSON.stringify(connectorList([]))).not.toMatch(/heldBack|registers|finds/);
    expect(JSON.stringify(setUpList([{ id: "moss/meta", state: "off", enabled: false } as never]))).not.toContain("finds");
    for (const c of CONNECTORS) if (c.finds !== undefined) expect([c.id, /^[a-z0-9-]+( [a-z0-9-]+)*$/.test(c.finds), c.finds.split(" ").includes(c.name.toLowerCase())]).toEqual([c.id, true, false]);
  });

  test("what works with money, starts something that is paid for, or publishes says so on its card", () => {
    const said = (id: string) => CONNECTORS.find((c) => c.id === id)?.limit ?? setUpList([{ id: `moss/${id}`, state: "off", enabled: false } as never])[0]?.about ?? "";
    for (const id of ["stripe", "paypal", "aws", "google-cloud", "runpod", "railway", "render", "replicate", "expo", "meta"]) expect([id, /money|cost/.test(said(id))]).toEqual([id, true]);
    for (const id of ["lovable", "higgsfield", "elevenlabs", "tripo"]) expect([id, said(id).includes("credits")]).toEqual([id, true]);
    for (const id of ["lovable", "replit", "netlify"]) expect([id, said(id).includes("for everyone")]).toEqual([id, true]);
    for (const c of CONNECTORS) expect([c.id, (c.limit ?? "").length <= 200, c.about.length <= 200]).toEqual([c.id, true, true]);
  });

  test("a bundled part that borrows MOSS Connect's helper is one of the person's own apps, and the other way round: it answers from home and is found on another environment", () => {
    const parts = join(import.meta.dir, "../../../../../plugins/moss/plugins");
    const borrows = readdirSync(parts).filter((d) => existsSync(join(parts, d, "moss.json"))
      && (JSON.parse(readFileSync(join(parts, d, "moss.json"), "utf8")) as { helper?: { of?: string } }).helper?.of !== undefined).map((d) => `moss/${d}`);
    expect(borrows.sort()).toEqual(MAC_PARTS.map((p) => p.plugin).sort());
  });

  test("it is served as the protocol says, before the plugins are read too", () => {
    const { connectors } = PLUGINS_METHODS.pluginConnectorList.result.parse(beforePluginsOpen("plugin.connector.list"));
    expect(connectors).toEqual(connectorList([]));
  });

  test("the person's own apps are there on a Mac alone, and only the ones this copy has", () => {
    const has = MAC_PARTS.slice(0, 3).map((p, i) => ({ id: p.plugin, state: i === 0 ? "running" : "off", enabled: i === 0 }) as never);
    expect(partList(has, "darwin").map((p) => [p.name, p.on])).toEqual([["Apple Calendar", true], ["Apple Mail", false], ["iMessage", false]]);
    expect([partList(has, "linux"), partList([], "darwin")]).toEqual([[], []]);
  });

  test("what the person sets up themselves is there on every system, with its page's steps", () => {
    const has = ["moss/google", "moss/slack", "moss/github", "moss/canva", "moss/google-cloud", "moss/meta", "moss/render"].map((id) => ({ id, state: "off", enabled: false }) as never);
    expect(setUpList(has).map((p) => [p.name, p.setUp, p.on])).toEqual([["Google", true, false], ["Slack", true, false], ["GitHub", true, false], ["Canva", true, false], ["Google Cloud", true, false], ["Meta", true, false], ["Render", true, false]]);
    for (const p of setUpList(has)) {
      const m = JSON.parse(readFileSync(join(import.meta.dir, "../../../../../plugins", ...p.plugin.replace("moss/", "moss/plugins/").split("/"), "moss.json"), "utf8")) as {
        guide: { text: string; url?: string }[]; enabledByDefault: boolean; contributes: { mcpServers: Record<string, { oauth?: { callbackPort?: number; callbackHost?: string } }> } };
      expect([p.id, m.enabledByDefault, new URL(m.guide[0]!.url!).protocol]).toEqual([p.id, false, "https:"]);
      // A way back the person enters at the maker's is the one the sign-in listens on (Slack's stands in its page's address).
      const { callbackPort, callbackHost } = Object.values(m.contributes.mcpServers)[0]!.oauth ?? {};
      if (callbackPort !== undefined) expect([p.id, decodeURIComponent(JSON.stringify(m.guide)).includes(`http://${callbackHost ?? "127.0.0.1"}:${callbackPort}/callback`)]).toEqual([p.id, true]);
    }
  });

  test("a service with no way in is named, for the person's own browser", () => {
    expect([byBrowser(["whatsapp", "gmail"]), byBrowser(["linear"]), byBrowser(["stock", "photos"]), byBrowser(["photos"])]).toEqual([["WhatsApp", "Gmail"], [], ["Unsplash"], []]);
    // One held back is named too, so a bot asked for it offers the browser.
    expect(byBrowser(["replicate"])).toEqual(["Replicate"]);
  });

  test("an address is known with or without its last slash, and another path of the same maker isn't", () => {
    expect([connectorAt("https://mcp.vercel.com/")?.id, connectorAt("https://huggingface.co/mcp?login")?.id]).toEqual(["vercel", "hugging-face"]);
    expect([connectorAt("https://gitlab.com/someone"), connectorAt("not an address")]).toEqual([undefined, undefined]);
    // AWS greets anybody at its bare address; this one asks for the sign-in at once, so "Connect" opens it.
    expect(connectorList([]).find((c) => c.id === "aws")?.address).toBe("https://aws-mcp.us-east-1.api.aws/mcp?oauth=initialize");
  });

  test("a maker's logo stands for its service, as the file the notices name with its page and day; every other has its letter", () => {
    const folder = join(import.meta.dir, "../connector-pictures"), notices = readFileSync(join(folder, "THIRD-PARTY.md"), "utf8");
    const files = readdirSync(folder).filter((f) => f.endsWith(".png")).map((f) => f.slice(0, -4)).sort();
    const rows = [...notices.matchAll(/^\| `([a-z0-9-]+)\.png` \| [^|]+ \| \d{4}-\d\d-\d\d \| [^|]+ \| [^|]*<https:\/\/[^|>]+> \|$/gm)].map((m) => m[1]!);
    expect(rows).toEqual(files);
    expect(Object.keys(CONNECTOR_PICTURES).sort()).toEqual(files);
    for (const id of files) {
      const png = readFileSync(join(folder, `${id}.png`));
      expect([id, CONNECTOR_PICTURES[id] === png.toString("base64"), png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([id, true, 96, 96]);
    }
    // Each belongs to a service in the list, or to one the person sets up by hand.
    const shown = [...connectorList([]), ...setUpList(["github", "canva"].map((id) => ({ id: `moss/${id}`, state: "off", enabled: false }) as never))];
    expect(shown.filter((c) => c.picture !== undefined).map((c) => c.id).sort()).toEqual(files);
    const listed = (picture: string) => PLUGINS_METHODS.pluginConnectorList.result.safeParse({ connectors: [{ ...connectorList([])[0]!, picture }] }).success;
    expect([listed(CONNECTOR_PICTURES.linear!), listed("A".repeat(65_540)), listed("https://logo.example/a.png")]).toEqual([true, false, false]);
    expect(setUpList([{ id: "moss/github", state: "off", enabled: false } as never])[0]?.picture).toBe(CONNECTOR_PICTURES.github);
  });
});
