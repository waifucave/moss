// The help of the `moss` command: the whole list, and one command's part of it for `moss <command> --help`.
import { CORE_VERSION } from "@waifucave/moss-core";

export const mainUsage = (version: string): string => `moss ${version} — commands:
  (none)                                       talk with your bots in this terminal
  daemon run|start|stop|install|uninstall|status | daemon check-server --image <path> [--json]
  autostart enable|disable|stop|remove|refresh|start|status | supervise | server install|uninstall
  ping | sessions | send <sessionId|new> <text> | watch <sessionId> | add-dir <sessionId> <path> [--persist] | cd <sessionId> <path>
  steer <sessionId> <text> | interrupt <sessionId> | compact <sessionId>
  status | doctor                              MOSS host, activity and setup; doctor also checks local files
  doctor --repair <operation>                  repair local runtime state with the engine stopped
  login [providerId] [index] | logout [providerId] [index]   default: ChatGPT. Keys come from a hidden prompt or stdin.
  credentials [list] [providerId] | credentials set <providerId> [index] | credentials remove <providerId> [index]
  login --api-key | --anthropic-key · logout --openai | --anthropic   (--anthropic-console has no plugin sign-in)
  model [provider/model]                       list models or set the default
  session delete <id> | bot delete <name|id> | account delete | erase   asks for typed confirmation
  app screenshot|frames|open|where | engine reset | --version
  agents                                          live roster of background/active sessions (stop, background, archive, resume)
  code [folder] --backend <id> [--model <m>] [--effort <e>] [--computer <Name>] [-p <prompt>]   start a coding session in a folder
  task start --bot <name|id> "<text>" | start --agent <backend> --folder <path> [--environment <Name>] [--level <level>] "<prompt>"
  task edit <id> [--level <level>] ["<new instructions>"]   change a coding session's level or follow up in the same conversation
  task status|result|cancel <id> | wait <id> [--timeout <s>]   (--json on each; exit 0 done, 1 failed, 2 timed out; a card waits for you in MOSS)
  --auto | --plan                              open a coding session in this folder, at that level (not the chat with your bots)
  resume [id] [msg]                            list coding sessions, or open one again
  trust <dir> [--list] | trust list | trust remove <path>
  skills                                          list discovered skills for this directory
  mcp | mcp serve                              list MCP servers or serve MOSS over stdio
  device pair [--join] | list | revoke <name>   pair this environment from its terminal (you type the four words), list or remove devices
  device leave | add-back <name>               this environment leaves your devices; add one back that it alone had removed
  device main [set <name>]                     which environment is the main one; make one the main
  device rename <name> <new-name> | folders [clear <folder>]
  device relay get | relay set n0 | relay set off | relay set custom <https-url>
  settings [list] | get <id> | set <id> <value> | choices <list>  [--on <environment>]   the Settings pages' entries, here or on another environment
  device key reset <moss|code|host>   let an app here whose answer key was lost register a new one
  plugin validate [<folder>] [--json] [--upgrade]   check a plugin folder
  plugin list | info | install | wrap | enable | disable | remove | restart | update | pin | unpin | index | review | dev | logs | new
  bg list <session> | bg peek <session> <taskId> | bg kill <session> <taskId>
  routines [list] | routines create "<spec>" [--policy auto|plan] -- <prompt>
    | routines delete <id> | routines enable <id> | routines disable <id>       legacy schedules (separate from Settings)
  init                                            generate/update MOSS.md by surveying the working folder
  migrate [--from <legacyHome>] [--status|--resume|--rollback] [--yes]        Migration B: copy a legacy home into this one
  migrate --cowork-schema --rollback [--home <dir>] [--yes]  roll back unused Cowork tables to v7; keep the SDK layout
  migrate-project [dir] [--yes]                   convert a folder's legacy instructions and settings to MOSS.md/.moss
  -p "<prompt>" [--auto|--plan] [--trust|--no-trust] [--model <providerId>/<modelId>]   headless agent turn (asks for tool approval unless --auto/--plan; --model picks this one session's model; \`moss model\` lists them)`;

export const MCP_USAGE = "usage: moss mcp [list] | get <name> | login <name> [--yes] [--confirm-issuer-change] | logout <name> [--forget-client] | set-secret <name> [--from-clipboard [--issuer <issuer>]] | add [-s local|user|project] [-t stdio|sse|http] [-e KEY=value...] [-H \"Name: value\"...] [--version-negotiation legacy|auto|<revision>] <name> <commandOrUrl> [-- args...] | add-json [-s local|user|project] <name> <json> | remove <name> [-s local|user|project] | rename <old> <new> [-s local|user|project] | permissions <server> [<tool> | '*'] [allow|ask|deny|default] | serve [--help]";
export const CLAUDE_PLUGIN_USAGE = "usage: moss plugin claude list | install <plugin>[@<marketplace>] [-s user|project|local] | uninstall <plugin>[@<marketplace>] [-s ...] | enable <plugin>[@<marketplace>] [-s ...] | disable <plugin>[@<marketplace>] [-s ...] | update <plugin>[@<marketplace>] | marketplace add|remove|list|update | restart <name>";
export const TRUST_USAGE = "usage: moss trust <dir> | moss trust --list | moss trust list | moss trust remove <path>";
export const ENGINE_PREPARE_USAGE = "usage: moss-core engine prepare --app <the app's bundle path> [--build <id>] [--start]";
export const BG_USAGE = "usage: moss bg list <session> | bg peek <session> <taskId> | bg kill <session> <taskId>";
export const ROUTINES_USAGE = 'usage: moss routines [list] | routines create "<spec>" [--policy auto|plan] -- <prompt…> | routines delete <id> | routines enable <id> | routines disable <id>';
export const DOCTOR_USAGE =
        "usage: moss doctor | moss doctor --repair rebuild-index" +
          " | --repair quarantine-tail --session <id> | --repair relink-backend --session <id> --backend <uuid>" +
          " | --repair detach-backend --session <id> | --repair restore-backup --backup <path>" +
          " | --repair adopt-legacy-session --session <id> [--keep recorded|canonical]";

const HELP = new Set(["--help", "-h"]);
/** Commands whose second word is a verb: `moss trust remove --help` asks for help too. In the others the second word is a
 *  person's own text or name and the third may be `--help` in earnest (`moss send new --help`). */
const WITH_VERBS = new Set(["daemon", "autostart", "server", "engine", "app", "quarantine", "credentials", "settings", "session", "bot", "account", "trust", "mcp", "plugin", "bg", "routines", "device"]);
/** Commands that answer `--help` with a text of their own. */
const OWN_HELP = new Set(["task", "workspace", "project", "sandbox"]);

/** The command's lines in the whole list: every entry one of whose parts starts with it, with the lines that go on from it. */
export function usageEntries(usage: string, command: string): string[] {
  const entries: string[] = [];
  for (const line of usage.split("\n").slice(1)) {
    if (/^ {2}\S/.test(line)) entries.push(line);
    else if (entries.length > 0) entries[entries.length - 1] += `\n${line}`;
  }
  return entries.filter((e) => e.trim().split(" | ").some((part) => part.trim().split(/\s+/)[0] === command));
}

/** Whether this is `moss <command> --help` (or `-h`), or `moss <command> <verb> --help`. */
export function helpAsked(argv: readonly string[]): boolean {
  const [command, first, second, third] = argv;
  if (command === undefined || OWN_HELP.has(command) || !(WITH_VERBS.has(command) || usageEntries(mainUsage(""), command).length > 0)) return false;
  if (command === "mcp" && first === "serve") return false;
  if (HELP.has(first ?? "")) return true;
  if (!WITH_VERBS.has(command)) return false;
  return HELP.has(second ?? "") || (command === "plugin" && first === "claude" && HELP.has(third ?? ""));
}

/** What `moss <command> --help` prints: the command's own usage where it has one, else its lines in the whole list. */
export async function usageOf(argv: readonly string[], autostart: string): Promise<string> {
  const command = argv[0]!;
  const core = () => import("@waifucave/moss-core");
  switch (command) {
    case "app": return (await import("./app-cli")).APP_USAGE;
    case "autostart": return autostart;
    case "bg": return BG_USAGE;
    case "code": return (await import("./code-cli")).CODE_USAGE;
    case "device": return (await import("./device-cli")).DEVICE_USAGE;
    case "doctor": return DOCTOR_USAGE;
    case "engine": return [(await core()).ENGINE_INSTALL_USAGE, ENGINE_PREPARE_USAGE, (await core()).ENGINE_RESET_USAGE].join("\n");
    case "erase": return (await core()).ERASE_USAGE;
    case "mcp": return MCP_USAGE;
    case "plugin": return argv[1] === "claude" ? CLAUDE_PLUGIN_USAGE : (await import("./moss-plugin-cli")).PLUGIN_USAGE;
    case "quarantine": return (await core()).QUARANTINE_USAGE;
    case "routines": return ROUTINES_USAGE;
    case "server": return (await import("./server-install")).SERVER_USAGE;
    case "session": case "bot": case "account": return (await import("./delete-cli")).DELETE_USAGE;
    case "settings": return (await import("./settings-list-cli")).SETTINGS_USAGE;
    case "trust": return TRUST_USAGE;
    default: return usageEntries(mainUsage(CORE_VERSION), command).join("\n");
  }
}
