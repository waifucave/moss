// The connectors MOSS knows by itself: what each entry has to say, and what is offered.
import { PLUGINS_METHODS } from "@waifucave/moss-protocol";
import { describe, expect, test } from "bun:test";
import { beforePluginsOpen } from "../../plugin-host/registry-methods";
import { CONNECTORS, connectorAt, connectorList } from "../connector-list";

describe("the connectors MOSS knows", () => {
  test("each has the maker's https address and page, one sentence of what it is for, and the day the page was read; no two are the same", () => {
    for (const c of CONNECTORS) {
      expect([c.id, new URL(c.address).protocol, new URL(c.docs).protocol]).toEqual([c.id, "https:", "https:"]);
      expect([c.id, /^[A-Z][^.]*(\.com)?[^.]*\.$/.test(c.about)]).toEqual([c.id, true]);
      expect([c.id, /^\d{4}-\d{2}-\d{2}$/.test(c.read)]).toEqual([c.id, true]);
    }
    for (const of of [(c: typeof CONNECTORS[number]) => c.id, (c: typeof CONNECTORS[number]) => c.address, (c: typeof CONNECTORS[number]) => c.name]) expect(new Set(CONNECTORS.map(of)).size).toBe(CONNECTORS.length);
  });

  test("the owner's nineteen are in it; one whose maker doesn't let MOSS in yet isn't offered", () => {
    expect(CONNECTORS).toHaveLength(19);
    const offered = connectorList([]).map((c) => c.id);
    expect(CONNECTORS.filter((c) => !offered.includes(c.id)).map((c) => c.id)).toEqual(["dropbox"]);
    expect(JSON.stringify(connectorList([]))).not.toContain("heldBack");
  });

  test("it is served as the protocol says, before the plugins are read too", () => {
    const { connectors } = PLUGINS_METHODS.pluginConnectorList.result.parse(beforePluginsOpen("plugin.connector.list"));
    expect(connectors).toEqual(connectorList([]));
  });

  test("an address is known with or without its last slash, and another path of the same maker isn't", () => {
    expect([connectorAt("https://mcp.vercel.com/")?.id, connectorAt("https://huggingface.co/mcp?login")?.id]).toEqual(["vercel", "hugging-face"]);
    expect([connectorAt("https://gitlab.com/someone"), connectorAt("not an address")]).toEqual([undefined, undefined]);
  });
});
