// The help of the `moss` command: the whole list, and one command's part of it for `moss <command> --help`.
import { CORE_VERSION, ENGINE_INSTALL_USAGE, ENGINE_RESET_USAGE, ERASE_USAGE, QUARANTINE_USAGE } from "@waifucave/moss-core";
import { t, usage as usageLine, usageOfCore } from "./words";

export const mainUsage = (version: string): string => `${t("cli.help.title", { version })}
  (none)                                       ${t("cli.help.chat")}
  daemon run|start|stop|install|uninstall|status | daemon check-server --image <path> [--json]
  autostart enable|disable|stop|remove|refresh|start|status | supervise | server install|uninstall
  ping | ping <bot|session> "<text>" [--now] [--json]   ${t("cli.help.ping")}
  ping <bot|session> ["<text>"] [--now] [--json] --after -- <command>   ${t("cli.help.pingAfter")}
  sessions | send <sessionId|new> <text> | watch <sessionId> | add-dir <sessionId> <path> [--persist] | cd <sessionId> <path>
  steer <sessionId> <text> | interrupt <sessionId> | compact <sessionId>
  status | doctor                              ${t("cli.help.status")}
  doctor --repair <operation>                  ${t("cli.help.repair")}
  login [providerId] [index] | logout [providerId] [index]   ${t("cli.help.login")}
  credentials [list] [providerId] | credentials set <providerId> [index] | credentials remove <providerId> [index]
  login --api-key | --anthropic-key · logout --openai | --anthropic   ${t("cli.help.console")}
  model [provider/model]                       ${t("cli.help.model")}
  session delete <id> | bot delete <name|id> | account delete | erase   ${t("cli.help.delete")}
  app screenshot|frames|open|where | engine reset | --version
  agents                                          ${t("cli.help.agents")}
  code [folder] --backend <id> [--model <m>] [--effort <e>] [--computer <Name>] [-p <prompt>]   ${t("cli.help.code")}
  task start --bot <name|id> "<text>" | start --agent <backend> --folder <path> [--environment <Name>] [--level <level>] "<prompt>"
  task edit <id> [--level <level>] ["<new instructions>"]   ${t("cli.help.taskEdit")}
  task status|result|cancel <id> | wait <id> [--timeout <s>]   ${t("cli.help.taskExit")}
  --auto | --plan                              ${t("cli.help.auto")}
  resume [id] [msg]                            ${t("cli.help.resume")}
  trust <dir> [--list] | trust list | trust remove <path>
  skills                                          ${t("cli.help.skills")}
  mcp | mcp serve                              ${t("cli.help.mcp")}
  device pair [--join] | list | revoke <name>   ${t("cli.help.devicePair")}
  device leave | add-back <name>               ${t("cli.help.deviceLeave")}
  device main [set <name>]                     ${t("cli.help.deviceMain")}
  device rename <name> <new-name> | folders [clear <folder>]
  device relay get | relay set n0 | relay set off | relay set custom <https-url>
  settings [list] | get <id> | set <id> <value> | choices <list>  [--on <environment>]   ${t("cli.help.settings")}
  reviewer compare <list.json> [--json]   ${t("cli.help.reviewer")}
  device key reset <moss|code|host>   ${t("cli.help.deviceKey")}
  plugin validate [<folder>] [--json] [--upgrade]   ${t("cli.help.pluginValidate")}
  plugin list | info | install | wrap | enable | disable | remove | restart | update | pin | unpin | index | review | dev | logs | new
  bg list <session> | bg peek <session> <taskId> | bg kill <session> <taskId>
  routines [list] | routines create "<spec>" [--policy auto|plan] -- <prompt>
    | routines delete <id> | routines enable <id> | routines disable <id>       ${t("cli.help.routines")}
  init                                            ${t("cli.help.init")}
  migrate [--from <legacyHome>] [--status|--resume|--rollback] [--yes]        ${t("cli.help.migrate")}
  migrate --cowork-schema --rollback [--home <dir>] [--yes]  ${t("cli.help.migrateCowork")}
  migrate-project [dir] [--yes]                   ${t("cli.help.migrateProject")}
  -p "<prompt>" [--auto|--plan] [--trust|--no-trust] [--model <providerId>/<modelId>]   ${t("cli.help.print")}
  MOSS_LANG=en|ja                                 ${t("cli.help.lang")}`;

export const MCP_USAGE = usageLine("moss mcp [list] | get <name> | login <name> [--yes] [--confirm-issuer-change] | logout <name> [--forget-client] | set-secret <name> [--from-clipboard [--issuer <issuer>]] | add [-s local|user|project] [-t stdio|sse|http] [-e KEY=value...] [-H \"Name: value\"...] [--version-negotiation legacy|auto|<revision>] <name> <commandOrUrl> [-- args...] | add-json [-s local|user|project] <name> <json> | remove <name> [-s local|user|project] | rename <old> <new> [-s local|user|project] | permissions <server> [<tool> | '*'] [allow|ask|deny|default] | serve [--help]");
export const CLAUDE_PLUGIN_USAGE = usageLine("moss plugin claude list | install <plugin>[@<marketplace>] [-s user|project|local] | uninstall <plugin>[@<marketplace>] [-s ...] | enable <plugin>[@<marketplace>] [-s ...] | disable <plugin>[@<marketplace>] [-s ...] | update <plugin>[@<marketplace>] | marketplace add|remove|list|update | restart <name>");
export const TRUST_USAGE = usageLine("moss trust <dir> | moss trust --list | moss trust list | moss trust remove <path>");
export const ENGINE_PREPARE_USAGE = usageLine("moss-core engine prepare --app <the app's bundle path> [--build <id>] [--start]");
export const BG_USAGE = usageLine("moss bg list <session> | bg peek <session> <taskId> | bg kill <session> <taskId>");
export const ROUTINES_USAGE = usageLine('moss routines [list] | routines create "<spec>" [--policy auto|plan] -- <prompt…> | routines delete <id> | routines enable <id> | routines disable <id>');
export const DOCTOR_USAGE = usageLine(
        "moss doctor | moss doctor --repair rebuild-index" +
          " | --repair quarantine-tail --session <id> | --repair relink-backend --session <id> --backend <uuid>" +
          " | --repair detach-backend --session <id> | --repair restore-backup --backup <path>" +
          " | --repair adopt-legacy-session --session <id> [--keep recorded|canonical]");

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
  switch (command) {
    case "app": return (await import("./app-cli")).APP_USAGE;
    case "autostart": return autostart;
    case "bg": return BG_USAGE;
    case "code": return (await import("./code-cli")).CODE_USAGE;
    case "device": return (await import("./device-cli")).DEVICE_USAGE;
    case "doctor": return DOCTOR_USAGE;
    case "engine": return [usageOfCore(ENGINE_INSTALL_USAGE), ENGINE_PREPARE_USAGE, usageOfCore(ENGINE_RESET_USAGE)].join("\n");
    case "erase": return usageOfCore(ERASE_USAGE);
    case "mcp": return MCP_USAGE;
    case "ping": return (await import("./ping-cli")).PING_USAGE;
    case "plugin": return argv[1] === "claude" ? CLAUDE_PLUGIN_USAGE : (await import("./moss-plugin-cli")).PLUGIN_USAGE;
    case "quarantine": return usageOfCore(QUARANTINE_USAGE);
    case "reviewer": return (await import("./reviewer-cli")).REVIEWER_USAGE;
    case "routines": return ROUTINES_USAGE;
    case "server": return usageOfCore((await import("./server-install")).SERVER_USAGE);
    case "session": case "bot": case "account": return (await import("./delete-cli")).DELETE_USAGE;
    case "settings": return (await import("./settings-list-cli")).SETTINGS_USAGE;
    case "trust": return TRUST_USAGE;
    default: return usageEntries(mainUsage(CORE_VERSION), command).join("\n");
  }
}
