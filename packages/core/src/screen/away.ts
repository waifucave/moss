// What a person can't do from elsewhere when no one is at this computer, said before they rely on it: with the display list, in the words the
// viewer shows under "When no one is there". Only what this computer's own settings make true now; each reader answers `undefined` when it can't
// tell, and nothing is said of it. Reads only, never a prompt, nothing changed.
import { basename } from "node:path";
import type { ScreenOs } from "@waifucave/moss-protocol";
import { answerOf } from "../platform/program-answer";

export interface AwayFacts {
  os: ScreenOs;
  /** This account is signed in by itself after a restart. */
  signsInByItself?: boolean;
  /** Minutes without use after which the computer sleeps; 0: it doesn't. */
  sleepsAfterMin?: number;
  /** It has a lid. */
  laptop?: boolean;
}

export const AWAY_RESTART = "After a restart someone has to sign in there first.";
export const AWAY_LID = "It sleeps when its lid is closed, and can't be reached then.";
export const AWAY_MONTHLY = "About once a month macOS asks there whether to keep allowing this. Viewing stops until someone clicks Allow.";
export const AWAY_WINDOWS_LOCK = "Its lock screen and Windows' security prompts can't be seen or used from here.";
export const awaySleep = (min: number): string => `It sleeps after ${min} ${min === 1 ? "minute" : "minutes"} without use, and can't be reached then.`;

export function awayLines(f: AwayFacts): string[] {
  return [
    ...(f.signsInByItself === true ? [] : [AWAY_RESTART]),
    ...(f.os === "windows" ? [AWAY_WINDOWS_LOCK] : []),
    ...(f.sleepsAfterMin !== undefined && f.sleepsAfterMin > 0 ? [awaySleep(f.sleepsAfterMin)] : []),
    ...(f.laptop === true ? [AWAY_LID] : []),
    ...(f.os === "macos" ? [AWAY_MONTHLY] : []),
  ];
}

/** The minutes of `pmset -g`'s `sleep` line; 0 while something keeps the Mac awake (macOS names it in brackets). */
export function macSleepMinutes(text: string): number | undefined {
  const m = /^\s*sleep\s+(\d+)(.*)$/m.exec(text);
  return m === null ? undefined : /prevented/.test(m[2]!) ? 0 : Number(m[1]);
}

/** The minutes of `powercfg /q … STANDBYIDLE` on mains power: the one hexadecimal value of the setting's AC index line, whatever the language
 *  (the two last such values are AC and DC, in this order). */
export function windowsSleepMinutes(text: string): number | undefined {
  const all = [...text.matchAll(/0x([0-9a-f]{8})\s*$/gim)].map((m) => Number.parseInt(m[1]!, 16));
  const ac = all.at(-2);
  return ac === undefined ? undefined : Math.round(ac / 60);
}

export type RunTool = (argv: string[]) => Promise<{ code: number | null; text: string }>;

const TOOL_MS = 1_500;
/** A system's own tool, for what it prints; one that takes longer is ended, and says nothing. */
export const runTool = async (argv: string[], ms = TOOL_MS): ReturnType<RunTool> => {
  try {
    const p = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true });
    const timer = setTimeout(() => p.kill(), ms);
    try {
      const { code, stdout: text } = await answerOf(p, basename(argv[0]!));
      return { code, text };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { code: null, text: "" };
  }
};

/** This computer's facts, each from the system's own tool. */
export async function readAwayFacts(os: ScreenOs, tool: RunTool = runTool, env: Readonly<Record<string, string | undefined>> = process.env): Promise<AwayFacts> {
  if (os === "macos") {
    const [login, power, batt] = await Promise.all([
      tool(["/usr/bin/defaults", "read", "/Library/Preferences/com.apple.loginwindow", "autoLoginUser"]),
      tool(["/usr/bin/pmset", "-g"]),
      tool(["/usr/bin/pmset", "-g", "batt"]),
    ]);
    const sleeps = macSleepMinutes(power.text);
    return {
      os,
      ...(login.code === null ? {} : { signsInByItself: login.code === 0 && login.text.trim() !== "" }),
      ...(sleeps === undefined ? {} : { sleepsAfterMin: sleeps }),
      ...(batt.code === 0 ? { laptop: /InternalBattery/.test(batt.text) } : {}),
    };
  }
  if (os === "windows") {
    const root = env.SystemRoot ?? "C:\\Windows";
    const [login, power] = await Promise.all([
      tool([`${root}\\System32\\reg.exe`, "query", "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon", "/v", "AutoAdminLogon"]),
      tool([`${root}\\System32\\powercfg.exe`, "/q", "SCHEME_CURRENT", "SUB_SLEEP", "STANDBYIDLE"]),
    ]);
    const sleeps = power.code === 0 ? windowsSleepMinutes(power.text) : undefined;
    return { os, ...(login.code === null ? {} : { signsInByItself: /AutoAdminLogon\s+REG_SZ\s+1\b/.test(login.text) }), ...(sleeps === undefined ? {} : { sleepsAfterMin: sleeps }) };
  }
  return { os };
}

/** The lines, read at most once in `KEEP_MS`; a system that doesn't answer in time is only waited for `WAIT_MS`. */
const KEEP_MS = 60_000;
const WAIT_MS = 1_800;
export function awayReader(os: ScreenOs, read: (os: ScreenOs) => Promise<AwayFacts> = readAwayFacts, now: () => number = Date.now): () => Promise<string[]> {
  let kept: { at: number; lines: Promise<string[]> } | undefined;
  return () => {
    if (kept === undefined || now() - kept.at > KEEP_MS) kept = { at: now(), lines: read(os).then(awayLines, () => awayLines({ os })) };
    const { lines } = kept;
    return Promise.race([lines, new Promise<string[]>((r) => { const t = setTimeout(() => r(awayLines({ os })), WAIT_MS); (t as { unref?: () => void }).unref?.(); })]);
  };
}
