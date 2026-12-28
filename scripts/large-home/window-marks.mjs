// Temporary marks in the runner checkout. Every variant gets the same clocks.
import { readFileSync, writeFileSync } from "node:fs";
if (process.env.RUNNER_ENVIRONMENT !== "github-hosted" || process.env.GITHUB_ACTIONS !== "true") throw Error("Runner only");
const side = process.argv[2];
const file = side === "desktop" ? "apps/desktop/src/main/index.ts" : "packages/core/src/daemon.ts";
let text = readFileSync(file, "utf8");
function replace(from, to) {
  if (text.split(from).length !== 2) throw Error("Expected one " + from);
  text = text.replace(from, () => to);
}
function before(line, mark) {
  replace(line, 'console.error("[boot-ms] ' + mark + '",Date.now()); ' + line);
}
if (side === "desktop") {
  replace("await hardenSession(session.defaultSession, log);", "const defaultReady = hardenSession(session.defaultSession, log);");
  replace("await hardenSession(ui, log);", "await Promise.all([defaultReady, hardenSession(ui, log)]);");
  replace('startClock.at("first dial");\n  await pair.start();', "await connectingNow;");
  replace("mayOpen = true;", 'mayOpen = true; startClock.at("first dial"); const connectingNow = pair.start();');
} else {
  before("const stageFrom = performance.now();", "stage");
  before("const opened = await during(\"registry: open\"", "scan");
  before('point("plugins: the registry is open; wiring it");', "registry");
  before('point("plugins: the plugin host is up; wiring its parts");', "host");
  before("pluginUiParts = pluginUi({", "ui");
  before("void pluginMcp.refresh();", "list");
  before('point("parts: the environment node, the browser and the agents are up");', "agents");
  const door = 'if (daemonParts === undefined && caller.kind === "user" && caller.client === "app" && startPage.has(method)) {';
  const release = 'if (caller.kind === "user" && caller.client === "app" && (method === "agent.recent" || method === "session.send" || method === "agent.start"))';
  replace("let preparing = false;", "let preparing = false; const editing = Promise.withResolvers<void>(); let markedEditor = false;");
  replace(door, release + ' { if (!markedEditor) console.error("[boot-ms] editor", Date.now()); markedEditor=true; editing.resolve(); } ' + door);
  if (side === "window") {
    // Same priority as opening a page. An explicit turn still goes to the
    // front through requestListings. The normal start-line bound stays intact.
    replace("void pluginMcp.refresh();", 'if (windowSeen && !markedEditor) { console.error("[boot-ms] yield", Date.now()); void starts.first(() => editing.promise); } void pluginMcp.refresh();');
    const reads = "packages/core/src/bundled-plugins-dir.ts";
    const code = readFileSync(reads, "utf8");
    if (!code.includes("const READ_WIDTH = 8;")) throw Error("Missing file reader");
    writeFileSync(reads, code.replace("const READ_WIDTH = 8;", "const READ_WIDTH = 2;"));
  }
}
writeFileSync(file, text);
