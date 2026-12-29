// `moss plugin validate <folder> [--json] [--upgrade]` (spec §5.6): a folder's class, contributions, points, hosts,
// capabilities, tools, settings and children, every finding and the OK's text, without running anything. Exits
// non-zero on any error. `--upgrade` first rewrites files in an older format to the newest one (§5.1 "Formats").
import { readdir, readFile, lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { bundledPluginsDir, isCompiledBinary, loadBundledManifest, readBundledFile, registry } from "@waifucave/moss-core";
import { declaredPointWords, parseJsonc } from "@waifucave/moss-plugin-sdk";
import { t, usage } from "./words";

/** Validation is offline. Read declarations from manifest data only, using
 * the installed engine's verified files or the source checkout's tree. */
async function pointWords(home?: string) {
  const manifests: unknown[] = [];
  const add = (text: string) => {
    const parsed = parseJsonc(text);
    if (parsed.ok) manifests.push(parsed.value);
  };
  const folders = async (root: string, children = true): Promise<void> => {
    const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const folder = join(root, dir.name), file = join(folder, "moss.json");
      const stat = await lstat(file).catch(() => undefined);
      if (!stat?.isFile()) continue;
      add(await readFile(file, "utf8").catch(() => ""));
      if (children) await folders(join(folder, "plugins"), false);
    }
  };
  if (isCompiledBinary()) {
    const { manifest } = await loadBundledManifest();
    const root = bundledPluginsDir(process.execPath, { mossHome: home });
    if (root) for (const file of Object.keys(manifest.files)) {
      if (!/^[^/]+\/(?:plugins\/[^/]+\/)?moss\.json$/.test(file)) continue;
      const read = readBundledFile(root, file, manifest);
      if (read.ok) add(new TextDecoder().decode(read.bytes));
    }
  } else await folders(resolve(import.meta.dir, "../../../plugins"));
  if (home) await folders(join(home, "plugins"));
  return declaredPointWords(manifests);
}

export interface ValidateRun {
  code: number;
  output: string;
}

export function parseValidateArgs(args: readonly string[]): { folder?: string; json: boolean; upgrade: boolean; error?: string } {
  let folder: string | undefined;
  let json = false;
  let upgrade = false;
  for (const a of args) {
    if (a === "--json") json = true;
    else if (a === "--upgrade") upgrade = true;
    else if (a.startsWith("-")) return { json, upgrade, error: t("cli.unknownOption", { flag: a }) };
    else if (folder === undefined) folder = a;
    else return { json, upgrade, error: t("cli.plugin.oneFolder") };
  }
  return { ...(folder === undefined ? {} : { folder }), json, upgrade };
}

const osName = (): "macos" | "windows" | "linux" => (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");

export async function runPluginValidate(args: readonly string[], cwd = process.cwd(), home?: string): Promise<ValidateRun> {
  const p = parseValidateArgs(args);
  if (p.error) return { code: 2, output: `${p.error}\n${usage("moss plugin validate [<folder>] [--json] [--upgrade]")}` };
  const folder = resolve(cwd, p.folder ?? ".");
  const upgraded = p.upgrade ? registry.upgradePluginFolder(folder) : [];
  const v = await registry.validatePluginFolder(folder, { os: osName(), points: await pointWords(home) });
  const failedUpgrade = upgraded.some((u) => u.status !== "upgraded");
  const code = v.ok && !failedUpgrade ? 0 : 1;
  if (p.json) return { code, output: JSON.stringify(p.upgrade ? { ...v, upgraded } : v, null, 2) };
  const head = upgraded.map((u) =>
    u.status === "upgraded" ? t("cli.plugin.formatUp", { file: u.file, format: u.format, from: String(u.from), to: String(u.to) })
      : u.status === "newer" ? t("cli.plugin.formatNewer", { file: u.file, format: u.format, from: String(u.from) })
        : t("cli.plugin.formatOdd", { file: u.file, format: u.format, from: String(u.from) }));
  if (p.upgrade && upgraded.length === 0) head.push(t("cli.plugin.formatNewest"));
  return { code, output: [...head, ...(head.length > 0 ? [""] : []), registry.renderValidation(v)].join("\n") };
}
