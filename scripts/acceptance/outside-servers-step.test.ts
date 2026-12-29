import { afterAll, expect, test } from "bun:test";
import { cpSync, readFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validatePluginFolder } from "../../packages/core/src/registry/validate";
import { NESTED_BODY, SERVERS_BODY, SERVERS_READY, serversWrong, writeServers } from "./outside-servers-step";

const root = realpathSync(mkdtempSync(join(tmpdir(), "l8-servers-step-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const CARD = "Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running as a server on this environment: /x/bun (its server \"page\"). It has your own access: your files, your network and your sign-ins. Its panel shows pages its own servers serve on this environment.";

test("the plugin validates, declares its one server, and its host and server name the placeholders the engine fills", async () => {
  const o = writeServers(join(root, "src"), join(root, "bin"), "/opt/acc/bun");
  const report = await validatePluginFolder(o.dir, { os: "macos" });
  expect(report.issues.filter((i) => i.severity === "error")).toEqual([]);
  const manifest = JSON.parse(readFileSync(join(o.dir, "moss.json"), "utf8")) as { host: { outside: { servers: unknown } } };
  expect(manifest.host.outside.servers).toEqual([{ name: "page", program: "/opt/acc/bun" }]);
  const host = readFileSync(join(o.dir, "host", "index.js"), "utf8");
  expect(host).toContain('"${port}", "${tokenFile}"');
  expect(host).toContain(SERVERS_READY);
  expect(readFileSync(o.script, "utf8")).toContain(SERVERS_BODY);
  expect(readFileSync(o.script, "utf8")).toContain(NESTED_BODY);
  // The fixture sends no framing headers: the app adds them.
  expect(readFileSync(o.script, "utf8").toLowerCase()).not.toContain("cross-origin");
});

// MOSS Editor (plugins/vscode) is checked here, not in its own test folder: its folder as installed goes through the core's validation, and a
// plugin's own files compile against the plugin SDK, never the core's source.
test("the MOSS Editor folder as installed validates with no error on each OS, and its card says it runs a program as you", async () => {
  const from = join(import.meta.dir, "..", "..", "plugins", "vscode");
  const installed = join(root, "vscode-installed", "vscode");
  cpSync(from, installed, { recursive: true, filter: (f) => !/(^|[\\/])(node_modules|test)([\\/]|$)/.test(f.slice(from.length)) });
  for (const os of ["macos", "windows", "linux"] as const) {
    const v = await validatePluginFolder(installed, { os, bundled: true });
    expect(v.issues.filter((i) => i.severity === "error").map((i) => `${os} ${i.code}: ${i.message}`)).toEqual([]);
    expect(v.okText.join("\n")).toContain("Careful: it runs a program as you");
  }
});

test("the verdict passes the row's answers and names each miss", () => {
  const report = { url: "http://127.0.0.1:41234/", token: 64 };
  const frame = { url: "http://127.0.0.1:41234/?token=abc", body: SERVERS_BODY, nested: { url: "http://127.0.0.1:41234/nested", body: NESTED_BODY } };
  expect(serversWrong({ card: CARD, report, frame })).toEqual([]);
  expect(serversWrong({ card: "", report, frame })).toHaveLength(2);
  expect(serversWrong({ card: CARD, report: { error: "answers on another address of this computer" }, frame: undefined })).toHaveLength(2);
  expect(serversWrong({ card: CARD, report: { url: "http://0.0.0.0:41234/", token: 64 }, frame })).toHaveLength(2);
  expect(serversWrong({ card: CARD, report, frame: { ...frame, body: "no" } })).toHaveLength(1);
  expect(serversWrong({ card: CARD, report, frame: { url: frame.url, body: SERVERS_BODY } })).toHaveLength(1);
  expect(serversWrong({ card: CARD, report, frame: { ...frame, nested: { url: "x", body: "no" } } })).toHaveLength(1);
  expect(serversWrong({ card: CARD, report, frame: undefined })).toHaveLength(1);
});
