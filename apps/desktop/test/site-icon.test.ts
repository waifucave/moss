// A tab's site icon: the page's own, fetched once through the tab's session, as a small data: URL; anything else falls back
// to the tab's type icon. No Electron here: the tab's session is a fake fetch.
import { describe, expect, test } from "bun:test";
import { isTabIcon, TAB_ICON_MAX } from "../src/main/browser/contract";
import { firstIcon, iconByteCap, siteIconData, sniffIcon, type IconFetch } from "../src/main/browser/site-icon";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const ICO = new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16]);

function server(answer: (url: string) => Response | Promise<Response>) {
  const asked: { url: string; cache: string }[] = [];
  const fetch: IconFetch = async (url, init) => {
    asked.push({ url, cache: init.cache });
    return answer(url);
  };
  return { fetch, asked };
}
const image = (bytes: Uint8Array, type: string, headers: Record<string, string> = {}) => new Response(new Uint8Array(bytes).buffer as ArrayBuffer, { headers: { "content-type": type, ...headers } });

describe("a site icon shows", () => {
  test("the page's declared icon, fetched once from where it said, cached, becomes a data: URL", async () => {
    const s = server(() => image(PNG, "image/png"));
    const icon = await siteIconData("https://example.com/favicon.png", s.fetch);
    expect(icon).toBe(`data:image/png;base64,${Buffer.from(PNG).toString("base64")}`);
    expect(isTabIcon(icon)).toBe(true);
    expect(s.asked).toEqual([{ url: "https://example.com/favicon.png", cache: "force-cache" }]);
  });

  test("an .ico is read for what it is, whatever its label among the image types", async () => {
    const s = server(() => image(ICO, "image/vnd.microsoft.icon"));
    expect(await siteIconData("https://example.com/favicon.ico", s.fetch)).toStartWith("data:image/x-icon;base64,");
  });

  test("an icon the page wrote inline needs no fetch; percent-encoded SVG is re-encoded", async () => {
    const s = server(() => { throw new Error("no fetch"); });
    const inline = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;
    expect(await siteIconData(inline, s.fetch)).toBe(inline);
    const svg = await siteIconData("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E", s.fetch);
    expect(svg).toStartWith("data:image/svg+xml;base64,");
    expect(Buffer.from(svg!.split(",")[1]!, "base64").toString()).toBe("<svg xmlns='http://www.w3.org/2000/svg'></svg>");
    expect(s.asked).toEqual([]);
  });

  test("the first of the page's icons that may load is the one asked for", () => {
    expect(firstIcon(["file:///etc/x.png", "javascript:alert(1)", "https://a.example/i.png", "https://b.example/j.png"])).toBe("https://a.example/i.png");
    expect(firstIcon([])).toBeUndefined();
    expect(firstIcon(["moss-ui://x/icon.png", 3])).toBeUndefined();
  });
});

describe("anything else falls back to the type's icon", () => {
  test("an answer bigger than an icon may be, by its length or by what it sends", async () => {
    const big = new Uint8Array(iconByteCap("png") + 1);
    big.set(PNG);
    expect(await siteIconData("https://example.com/i.png", server(() => image(big, "image/png")).fetch)).toBeUndefined();
    expect(await siteIconData("https://example.com/i.png", server(() => image(PNG, "image/png", { "content-length": String(TAB_ICON_MAX * 4) })).fetch)).toBeUndefined();
  });

  test("an answer that isn't an image: by its type, or by its bytes", async () => {
    const html = new TextEncoder().encode("<!doctype html><title>Not found</title>");
    expect(await siteIconData("https://example.com/i.png", server(() => image(html, "text/html")).fetch)).toBeUndefined();
    expect(await siteIconData("https://example.com/i.png", server(() => image(html, "image/png")).fetch)).toBeUndefined();
    expect(await siteIconData("https://example.com/i.png", server(() => image(new Uint8Array(0), "image/png")).fetch)).toBeUndefined();
  });

  test("a missing icon or a failed fetch, asked once", async () => {
    const missing = server(() => new Response("nope", { status: 404, headers: { "content-type": "image/png" } }));
    expect(await siteIconData("https://example.com/favicon.ico", missing.fetch)).toBeUndefined();
    expect(missing.asked.length).toBe(1);
    const down = server(() => { throw new TypeError("net::ERR_CONNECTION_REFUSED"); });
    expect(await siteIconData("https://example.com/favicon.ico", down.fetch)).toBeUndefined();
    expect(down.asked.length).toBe(1);
  });

  test("a place the browser never loads is never asked", async () => {
    const s = server(() => image(PNG, "image/png"));
    for (const url of ["file:///tmp/i.png", "moss-ui://shell/i.png", "ftp://example.com/i.png"]) expect(await siteIconData(url, s.fetch)).toBeUndefined();
    expect(s.asked).toEqual([]);
  });

  test("an inline icon that isn't an image's bytes", async () => {
    expect(await siteIconData("data:image/png;base64,PGh0bWw+", server(() => image(PNG, "image/png")).fetch)).toBeUndefined();
    expect(await siteIconData("data:text/html,<b>x</b>", server(() => image(PNG, "image/png")).fetch)).toBeUndefined();
  });

  test("the bytes decide the type", () => {
    expect([sniffIcon(PNG), sniffIcon(ICO), sniffIcon(new TextEncoder().encode("<?xml version='1.0'?><svg/>")), sniffIcon(new TextEncoder().encode("<html>"))]).toEqual(["png", "x-icon", "svg+xml", undefined]);
  });
});
