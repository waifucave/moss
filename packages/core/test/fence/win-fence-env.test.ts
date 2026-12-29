// The fence's Windows function fixes, as pure rows (any OS): a long command goes to the shell as a script file, git trusts
// the folders a command works in, a command gets the system's non-secret variables and its account's name, and the person's
// registry values with a non-ASCII letter are read exactly. The same behaviours on a real runner: test/fence/win-fenced.e2e.test.ts
// and test/parity/windows/.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitSafeDirectoryEnv, PS_UTF8, shellArgv, shellScriptArgv, winChildEnv, WIN_COMMAND_INLINE_MAX, writeCommandScript } from "../../src/fence/win-fenced";
import { parseRegExact, readPersonEnv, readPersonEnvNow, regExactArgs } from "../../src/fence/win-tool-env";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("a long command goes to the shell as a script file", () => {
  test("Git Bash reads it with forward slashes, PowerShell runs it as a file with the same options; short commands keep -c / -Command", () => {
    expect(shellScriptArgv("bash", "C:\\Git\\bin\\bash.exe", "C:\\t\\.moss-home-ab\\command.sh")).toEqual(["C:\\Git\\bin\\bash.exe", "C:/t/.moss-home-ab/command.sh"]);
    expect(shellScriptArgv("powershell", "C:\\ps.exe", "C:\\t\\command.ps1")).toEqual(["C:\\ps.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "C:\\t\\command.ps1"]);
    expect(shellArgv("bash", "b", "echo hi")).toEqual(["b", "-c", "echo hi"]);
    expect(WIN_COMMAND_INLINE_MAX).toBeLessThan(30_000);
  });

  test("the script holds the command as it is (PowerShell's with the UTF-8 mark)", () => {
    const dir = mkdtempSync(join(tmpdir(), "win-script-"));
    temps.push(dir);
    const text = `cat > f <<'EOF'\n${"é".repeat(50_000)}\nEOF\n`;
    const sh = writeCommandScript("bash", text, dir);
    expect(readFileSync(sh, "utf8")).toBe(text);
    const ps = writeCommandScript("powershell", "'é'", dir);
    expect(readFileSync(ps, "utf8").startsWith(`\uFEFF${PS_UTF8}\r\n'é'\r\n`)).toBe(true);
    expect([sh.endsWith("command.sh"), ps.endsWith("command.ps1")]).toEqual([true, true]);
  });
});

describe("git trusts the folders the command works in", () => {
  test("safe.directory for each folder and what is inside it, forward slashes, never *, once per folder, a drive's root left out", () => {
    const e = gitSafeDirectoryEnv(["C:\\Users\\me\\proj", "c:\\users\\me\\PROJ\\", "D:\\", "relative", "C:\\other"]);
    expect(e).toEqual({
      GIT_CONFIG_COUNT: "4",
      GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "C:/Users/me/proj",
      GIT_CONFIG_KEY_1: "safe.directory", GIT_CONFIG_VALUE_1: "C:/Users/me/proj/*",
      GIT_CONFIG_KEY_2: "safe.directory", GIT_CONFIG_VALUE_2: "C:/other",
      GIT_CONFIG_KEY_3: "safe.directory", GIT_CONFIG_VALUE_3: "C:/other/*",
    });
    expect(Object.values(e)).not.toContain("*");
    expect(gitSafeDirectoryEnv([])).toEqual({});
    expect(Object.keys(gitSafeDirectoryEnv(Array.from({ length: 100 }, (_, i) => `C:\\p${i}`))).length).toBe(1 + 48 * 2);
  });
});

describe("the command's environment", () => {
  const base = { profileRoot: "C:\\t\\h", temp: "C:\\t", systemRoot: "C:\\Windows", gitRoot: null, gitTemplate: "C:\\g" };
  const system = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", ProgramW6432: "C:\\Program Files", ProgramData: "C:\\ProgramData", SystemDrive: "C:", PROCESSOR_ARCHITECTURE: "AMD64", NUMBER_OF_PROCESSORS: "4", OS: "Windows_NT", GH_TOKEN: "dummy123", USERNAME: "runner" };

  test("the system's non-secret variables and the account's USERNAME; nothing else of the process's", () => {
    const e = winChildEnv({ ...base, system, username: "MYPC\\moss-sb-a" });
    expect(e).toMatchObject({ ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", ProgramW6432: "C:\\Program Files", ProgramData: "C:\\ProgramData", SystemDrive: "C:", PROCESSOR_ARCHITECTURE: "AMD64", NUMBER_OF_PROCESSORS: "4", OS: "Windows_NT", USERNAME: "moss-sb-a" });
    expect(e.GH_TOKEN).toBeUndefined();
    expect(winChildEnv({ ...base, system: {}, username: "moss-sb-a" }).SystemDrive).toBe("C:");
    expect(winChildEnv({ ...base, system }).USERNAME).toBeUndefined();
  });

  test("git's safe.directory entries come with the folders named", () => {
    const e = winChildEnv({ ...base, system: {}, safeDirectories: ["C:\\proj"] });
    expect(e).toMatchObject({ GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "C:/proj", GIT_CONFIG_VALUE_1: "C:/proj/*" });
    expect(winChildEnv({ ...base, system: {} }).GIT_CONFIG_COUNT).toBeUndefined();
  });
});

describe("registry values with a letter outside ASCII are read exactly", () => {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
  const exactOut = [
    `M ${b64("Path")} ExpandString ${b64("%SystemRoot%\\system32;C:\\Temp\\José\\bin")}`,
    `U ${b64("Path")} ExpandString ${b64("C:\\Users\\José\\bin")}`,
    `U ${b64("JAVA_HOME")} String ${b64("C:\\jdk")}`,
    "",
  ].join("\r\n");
  const garbled = "\r\n    Path    REG_EXPAND_SZ    C:\\Users\\Jos\uFFFD\\bin\r\n";

  test("parseRegExact: base64 of UTF-8 names and values, the type by its kind; none when no machine value came", () => {
    const got = parseRegExact(exactOut)!;
    expect(got.machine).toEqual([{ name: "Path", type: "REG_EXPAND_SZ", data: "%SystemRoot%\\system32;C:\\Temp\\José\\bin" }]);
    expect(got.user.map((v) => [v.name, v.type, v.data])).toEqual([["Path", "REG_EXPAND_SZ", "C:\\Users\\José\\bin"], ["JAVA_HOME", "REG_SZ", "C:\\jdk"]]);
    expect(parseRegExact("")).toBeNull();
    expect(parseRegExact(`U ${b64("Path")} String ${b64("x")}`)).toBeNull();
  });

  test("regExactArgs is Windows PowerShell from SystemRoot with an encoded command that prints ASCII only", () => {
    const a = regExactArgs("D:\\WINNT");
    expect(a[0]).toBe("D:\\WINNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(a).toContain("-NoProfile");
    const script = Buffer.from(a[a.indexOf("-EncodedCommand") + 1]!, "base64").toString("utf16le");
    expect(script).toContain("ToBase64String");
    expect(script).toContain("DoNotExpandEnvironmentNames");
  });

  test("readPersonEnvNow: reg.exe's garbled text is replaced by the exact read; plain ASCII stays the one fast read", async () => {
    const calls: string[] = [];
    const exec = async (argv: readonly string[]) => {
      calls.push(argv[0]!.toLowerCase().includes("powershell") ? "ps" : "reg");
      return argv[0]!.toLowerCase().includes("powershell") ? { code: 0, stdout: exactOut, stderr: "" } : { code: 0, stdout: garbled, stderr: "" };
    };
    const got = await readPersonEnvNow({ systemRoot: "C:\\Windows", exec, isFolder: async () => true, processEnv: { SystemRoot: "C:\\Windows" } });
    expect(got.env?.user.get("PATH")?.data).toBe("C:\\Users\\José\\bin");
    expect(got.env?.user.get("JAVA_HOME")?.data).toBe("C:\\jdk");
    expect(calls.filter((c) => c === "ps")).toHaveLength(1);
    const plain = "\r\n    Path    REG_EXPAND_SZ    C:\\Windows\r\n";
    const calls2: string[] = [];
    const ascii = await readPersonEnvNow({ systemRoot: "C:\\Windows", exec: async (argv) => { calls2.push(argv[0]!); return { code: 0, stdout: plain, stderr: "" }; }, isFolder: async () => true });
    expect(calls2).toHaveLength(2);
    expect(ascii.env?.user.get("PATH")?.data).toBe("C:\\Windows");
    // The exact read failing leaves reg.exe's own text, as before.
    const failed = await readPersonEnvNow({ systemRoot: "C:\\Windows", exec: async (argv) => argv[0]!.toLowerCase().includes("powershell") ? { code: 1, stdout: "", stderr: "x" } : { code: 0, stdout: garbled, stderr: "" }, isFolder: async () => true });
    expect(failed.env?.user.get("PATH")?.data).toContain("Jos");
  });

  test("readPersonEnv (the synchronous read) does the same", () => {
    const env = readPersonEnv("C:\\Windows", { query: (k) => (k.startsWith("HKLM") ? garbled : garbled), exact: () => parseRegExact(exactOut) });
    expect(env?.user.get("PATH")?.data).toBe("C:\\Users\\José\\bin");
    const plain = readPersonEnv("C:\\Windows", { query: () => "\r\n    Path    REG_SZ    C:\\x\r\n", exact: () => { throw new Error("not asked"); } });
    expect(plain?.machine.get("PATH")?.data).toBe("C:\\x");
  });
});
