// "Use moss in the terminal" on Windows: `<MOSS home>\bin` on the user's own `Path` (HKCU\Environment, no admin), then the
// broadcast that tells Explorer, and so every terminal opened after it, that the environment changed.
//
// The edit is a pure function over the value as stored (unexpanded: `%USERPROFILE%\…` entries stay as they are). Entries
// compare without case and without a trailing `\`; every other entry, empty ones included, is kept byte for byte. The
// registry is behind `UserPathStore`: the engine's is Windows PowerShell reading and writing the value through .NET's
// registry API, which keeps the value's kind (REG_EXPAND_SZ stays REG_EXPAND_SZ; `setx` and `reg.exe`'s text would not
// keep it, or garble a name outside ASCII), with the value passed in base64 so no code page or quoting touches it.
import { win32 } from "node:path";
import { answerOf } from "../platform/program-answer";

const norm = (entry: string): string => entry.trim().replace(/^"(.*)"$/, "$1").replace(/[\\/]+$/, "").toLowerCase();

/** Whether the `Path` value holds the folder. */
export function pathHas(value: string, dir: string): boolean {
  const want = norm(dir);
  return value.split(";").some((e) => e.trim() !== "" && norm(e) === want);
}

/** The value with the folder added at its end, or the value as it was when the folder is in it already. */
export function addToPath(value: string, dir: string): string {
  if (pathHas(value, dir)) return value;
  if (value === "") return dir;
  return value.endsWith(";") ? `${value}${dir}` : `${value};${dir}`;
}

/** The value with every entry naming the folder taken out (and their `;`), the rest as it was. */
export function removeFromPath(value: string, dir: string): string {
  if (!pathHas(value, dir)) return value;
  const want = norm(dir);
  return value.split(";").filter((e) => e.trim() === "" || norm(e) !== want).join(";");
}

/** The user's `Path` as stored: its text unexpanded and its kind; null when the user has none. */
export interface StoredPath { value: string; kind: "REG_SZ" | "REG_EXPAND_SZ" }

/** The registry seam: the engine's is `powershellUserPath`; the tests' a map, or a scratch value on a Windows runner. */
export interface UserPathStore {
  read(): Promise<StoredPath | null>;
  /** Writes the value in the kind given; an empty value removes it. */
  write(v: StoredPath): Promise<void>;
  /** Tells the running programs the environment changed (`WM_SETTINGCHANGE` "Environment"); whether it was sent. */
  broadcast(): Promise<boolean>;
}

/** Adds or removes the folder through the store; writes (and broadcasts) only when the value changes. Answers whether it is
 *  on the `Path` after. */
export async function setUserPath(store: UserPathStore, dir: string, on: boolean): Promise<boolean> {
  const now = await store.read();
  const value = now?.value ?? "";
  const next = on ? addToPath(value, dir) : removeFromPath(value, dir);
  if (next !== value) {
    await store.write({ value: next, kind: now?.kind ?? "REG_EXPAND_SZ" });
    await store.broadcast();
  }
  return pathHas(next, dir);
}

// The scripts take their one value in base64 of UTF-8 (`$args` stay ASCII) and print the value the same way.
const READ_SCRIPT = (name: string): string => [
  "$ErrorActionPreference = 'Stop'",
  "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')",
  `if ($null -eq $k -or $null -eq $k.GetValue('${name}')) { Write-Output 'NONE'; exit 0 }`,
  `$kind = $k.GetValueKind('${name}').ToString()`,
  `$v = [string]$k.GetValue('${name}', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)`,
  "Write-Output ($kind + ' ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($v)))",
].join("\n");

const WRITE_SCRIPT = (name: string, b64: string, kind: "String" | "ExpandString"): string => [
  "$ErrorActionPreference = 'Stop'",
  `$v = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))`,
  "$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
  `if ($v -eq '') { $k.DeleteValue('${name}', $false) } else { $k.SetValue('${name}', $v, [Microsoft.Win32.RegistryValueKind]::${kind}) }`,
  "$k.Close()",
].join("\n");

const BROADCAST_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -Namespace MossCli -Name Env -MemberDefinition '[DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, UIntPtr w, string l, uint f, uint t, out UIntPtr r);'",
  "$r = [UIntPtr]::Zero",
  // HWND_BROADCAST, WM_SETTINGCHANGE, SMTO_ABORTIFHUNG, 5 s per window.
  "[void][MossCli.Env]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$r)",
].join("\n");

/** The argv that runs one of the scripts with Windows PowerShell at its System32 path. */
export function powershellArgs(systemRoot: string, script: string): string[] {
  return [win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}

/** What the read script printed, or undefined when it isn't its answer. */
export function parseStoredPath(stdout: string): StoredPath | null | undefined {
  const line = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "").pop();
  if (line === "NONE") return null;
  const m = /^(String|ExpandString)(?: ([A-Za-z0-9+/=]*))?$/.exec(line ?? "");
  if (m === null) return undefined;
  return { kind: m[1] === "String" ? "REG_SZ" : "REG_EXPAND_SZ", value: Buffer.from(m[2] ?? "", "base64").toString("utf8") };
}

/** A program run: argv, awaited, bounded. */
export type Exec = (argv: readonly string[], timeoutMs: number) => Promise<{ code: number; stdout: string }>;

const spawnExec: Exec = async (argv, timeoutMs) => {
  const p = Bun.spawn([...argv], { stdout: "pipe", stderr: "ignore", stdin: "ignore", windowsHide: true });
  const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs);
  try {
    const { code, stdout } = await answerOf(p, "the user's Path");
    return { code, stdout };
  } finally { clearTimeout(timer); }
};

/** The engine's store: the user's `Path` (`name`: another value of the same key, for a test on a Windows runner). */
export function powershellUserPath(o: { systemRoot: string; name?: string; exec?: Exec }): UserPathStore {
  const name = o.name ?? "Path";
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error("a value name of letters, digits and _ only");
  const exec = o.exec ?? spawnExec;
  return {
    async read() {
      const r = await exec(powershellArgs(o.systemRoot, READ_SCRIPT(name)), 20_000);
      const v = r.code === 0 ? parseStoredPath(r.stdout) : undefined;
      if (v === undefined) throw new Error("the user's Path could not be read");
      return v;
    },
    async write(v) {
      const b64 = Buffer.from(v.value, "utf8").toString("base64");
      const r = await exec(powershellArgs(o.systemRoot, WRITE_SCRIPT(name, b64, v.kind === "REG_SZ" ? "String" : "ExpandString")), 20_000);
      if (r.code !== 0) throw new Error("the user's Path could not be written");
    },
    async broadcast() {
      // The value is written whatever this answers: a program that missed the broadcast sees it at its next start.
      const r = await exec(powershellArgs(o.systemRoot, BROADCAST_SCRIPT), 30_000).catch(() => undefined);
      return r?.code === 0;
    },
  };
}
