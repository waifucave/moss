// One fenced command of a bot, as the engine runs it (the last app's uninstall, last-app.ps1): its Bash writes a file in the bot's own folder and
// reads it back. Prints what came out; exit 0 when it ran in the sandbox and answered. argv: the MOSS home, then a word to write.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { MossFence } from "../../../packages/core/src/fence/fence";
import { fencedSpawner } from "../../../packages/core/src/fence/fenced-process";
import { botSandboxSettings } from "../../../packages/core/src/fence/sandbox-settings";
import { windowsShellTools } from "../../../packages/core/src/fence/win-shell-tools";

const moss = process.argv[2]!, word = process.argv[3]!;
const home = process.env.USERPROFILE!;
const scratch = join(moss, "scratch", "smoke"), bot = join(moss, "bots", "smoke");
for (const d of [scratch, bot]) mkdirSync(d, { recursive: true });
const fence = new MossFence({ home, mossHome: moss });
const spawner = fencedSpawner({ fence });
const caller = { kind: "session", sessionId: "smoke", sessionKind: "bot", bot: "smoke" } as unknown as Parameters<typeof windowsShellTools>[0]["caller"];
const bash = windowsShellTools({
  spawner, caller, kind: "bot", cwd: () => scratch, userHome: home, temp: fence.temp, mossHome: moss,
  sandbox: () => botSandboxSettings(fence.forCaller(caller).policy(), { mossHome: moss, userHome: home, level: undefined, windows: true, ownFolders: [scratch, bot], pathFolders: [] }),
}).find((t) => t.name === "Bash")!;
const r = await bash.run({ command: `echo ${word} > ${word}.txt; cat ${word}.txt; whoami`, timeout: 300_000 });
console.log(r.text);
// (`whoami`: a pool account, never the person.)
process.exit(!r.isError && r.text.includes(word) && r.text.includes("moss-sb-") ? 0 : 1);
