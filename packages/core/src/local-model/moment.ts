// Whether now is a good moment to fetch a gigabyte: not on a connection the person pays for by the amount, not on a battery that is low. Each system's
// own tool is asked, and only when a download is about to begin or is under way. A system that gives no answer holds nothing up.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { runTool, type RunTool } from "../screen/away";

export const METERED_TEXT = "It waits for a connection that isn't paid by the amount.";
export const BATTERY_TEXT = "The battery is low. It waits for the charger.";
/** Low: running on it, with less than this left. */
const LOW_PERCENT = 30;
/** Windows' own shell takes seconds to start on a busy computer. */
const TOOL_MS = 15_000;

/** `ifconfig -v` of the way out: the system marks a phone's hotspot `EXPENSIVE` and Low Data Mode `CONSTRAINED`. */
export const macMetered = (text: string): boolean => /[<,](EXPENSIVE|CONSTRAINED)[,>]/.test(text);

/** `pmset -g batt`. */
const macOnBattery = (text: string): boolean => /drawing from 'Battery Power'/.test(text);
export function macBatteryLow(text: string): boolean {
  const left = /(\d+)%/.exec(text);
  return macOnBattery(text) && left !== null && Number(left[1]) < LOW_PERCENT;
}

/** NetworkManager's `Metered`: 1 yes, 3 yes as far as it can tell. */
export const linuxMetered = (text: string): boolean => /^u [13]\s*$/.test(text.trim());

/** What `WINDOWS_SCRIPT` prints. */
const windowsOnBattery = (text: string): boolean => /^battery=[145],/m.test(text);
export function windowsMoment(text: string): { metered: boolean; low: boolean } {
  const battery = /^battery=(\d+),(\d+)\s*$/m.exec(text);
  return {
    metered: /^cost=(Fixed|Variable)\s*$/m.test(text),
    // 1: discharging; 4 and 5: low and critical, which is said while discharging too.
    low: battery !== null && windowsOnBattery(text) && Number(battery[2]) < LOW_PERCENT,
  };
}
const WINDOWS_SCRIPT = `$ErrorActionPreference='SilentlyContinue'
$p=[Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime]::GetInternetConnectionProfile()
if($p){"cost="+$p.GetConnectionCost().NetworkCostType}
$b=Get-CimInstance Win32_Battery | Select-Object -First 1
if($b){"battery="+$b.BatteryStatus+","+$b.EstimatedChargeRemaining}`;

const windowsPower = (tool: RunTool) => tool([join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT]);

async function linuxBattery(root: string, lowOnly: boolean): Promise<boolean> {
  const read = (dir: string, name: string): Promise<string> => readFile(join(root, dir, name), "utf8").then((t) => t.trim(), () => "");
  for (const dir of await readdir(root).catch(() => [])) {
    // `scope: Device` is a mouse's or a headset's own.
    if ((await read(dir, "type")) !== "Battery" || (await read(dir, "scope")) === "Device") continue;
    if ((await read(dir, "status")) !== "Discharging") continue;
    if (!lowOnly) return true;
    const left = await read(dir, "capacity");
    if (left !== "" && Number(left) < LOW_PERCENT) return true;
  }
  return false;
}

/** Some background work waits for mains power even with a full battery. */
export async function onBattery(platform: NodeJS.Platform = process.platform, tool: RunTool = (argv) => runTool(argv, TOOL_MS), supplies = "/sys/class/power_supply"): Promise<boolean> {
  if (platform === "darwin") return macOnBattery((await tool(["/usr/bin/pmset", "-g", "batt"])).text);
  if (platform === "win32") return windowsOnBattery((await windowsPower(tool)).text);
  return linuxBattery(supplies, false);
}

/** Why not now, in a sentence for the person; undefined: go on. */
export async function whyNotNow(platform: NodeJS.Platform = process.platform, tool: RunTool = (argv) => runTool(argv, TOOL_MS), supplies = "/sys/class/power_supply"): Promise<string | undefined> {
  let metered = false, low = false;
  if (platform === "darwin") {
    const way = /interface:\s*(\S+)/.exec((await tool(["/sbin/route", "-n", "get", "default"])).text)?.[1];
    metered = way !== undefined && macMetered((await tool(["/sbin/ifconfig", "-v", way])).text);
    low = macBatteryLow((await tool(["/usr/bin/pmset", "-g", "batt"])).text);
  } else if (platform === "win32") {
    ({ metered, low } = windowsMoment((await windowsPower(tool)).text));
  } else {
    metered = linuxMetered((await tool(["busctl", "--system", "get-property", "org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager", "org.freedesktop.NetworkManager", "Metered"])).text);
    low = await linuxBattery(supplies, true);
  }
  return metered ? METERED_TEXT : low ? BATTERY_TEXT : undefined;
}
