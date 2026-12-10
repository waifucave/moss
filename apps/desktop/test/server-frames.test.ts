// A plugin that declares servers of its own (`host.outside.servers`) may frame the pages they serve on this computer:
// its layer's CSP adds the loopback frame sources, and its document's Connection-Allowlist names them. Every other
// layer's headers are byte for byte what they were.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { IMPORT_MAP, SERVER_FRAME_SOURCES, connectionAllowlist, layerCsp, layerHeaders } from "../src/main/ui/documents";

const hash = `'sha256-${createHash("sha256").update(JSON.stringify(IMPORT_MAP)).digest("base64")}'`;
/** The layer CSP as it was before servers existed, written out. */
const before = (wasm: boolean) => [
  "default-src 'none'",
  `script-src 'self' ${hash}${wasm ? " 'wasm-unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src moss-plugin: moss-sealed:",
  "frame-ancestors moss-core: moss-plugin:",
  "form-action 'none'",
  "object-src 'none'",
  "base-uri 'none'",
].join("; ");

describe("server frames", () => {
  test("only a plugin that declares a server gets the widened frame-src; another plugin's CSP is unchanged", () => {
    for (const wasm of [false, true]) {
      expect(layerCsp([], wasm)).toBe(before(wasm));
      expect(layerCsp([], wasm, false)).toBe(before(wasm));
      expect(layerCsp([], wasm, true)).toBe(before(wasm).replace("frame-src moss-plugin: moss-sealed:", "frame-src moss-plugin: moss-sealed: http://127.0.0.1:* http://localhost:*"));
    }
    expect(SERVER_FRAME_SOURCES).toEqual(["http://127.0.0.1:*", "http://localhost:*"]);
    const plain = layerHeaders("text/html; charset=utf-8", [], ["moss", "editor"], true, false);
    const serving = layerHeaders("text/html; charset=utf-8", [], ["moss", "editor"], true, false, true);
    expect(plain["Content-Security-Policy"]).toBe(before(true));
    expect(serving["Content-Security-Policy"]).toContain("frame-src moss-plugin: moss-sealed: http://127.0.0.1:* http://localhost:*");
  });

  test("its document's Connection-Allowlist names the loopback servers; a script's and every other layer's are unchanged", () => {
    expect(connectionAllowlist([], ["moss", "editor"])).toBe('("moss-plugin://moss/*" "moss-plugin://editor/*" "moss-sealed://card/*" response-origin)');
    expect(connectionAllowlist([], ["moss", "editor"], true)).toBe('("moss-plugin://moss/*" "moss-plugin://editor/*" "http://127.0.0.1:*/*" "http://localhost:*/*" "moss-sealed://card/*" response-origin)');
    expect(layerHeaders("text/javascript; charset=utf-8", [], ["moss"], true, false, true)["Connection-Allowlist"]).toBe('("moss-sealed://card/*" response-origin)');
    expect(layerHeaders("text/html; charset=utf-8", [], ["moss"])["Connection-Allowlist"]).toBe('("moss-plugin://moss/*" "moss-sealed://card/*" response-origin)');
  });
});
