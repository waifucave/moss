// Builds this plugin's helper, `helper/OpenSky Helper.app` (the manifest's `helper.bin["darwin-arm64"]`), from the
// runtime's `drivers/macos/SkyDriver.swift`, with OpenSky's own `scripts/build-helper.mjs` (swiftc, Info.plist,
// codesign). macOS only; fetch the runtime first (scripts/fetch-runtime.ts).
//
//   bun scripts/build-helper.ts                                         signed ad hoc (development)
//   bun scripts/build-helper.ts --dev                                   OpenSky's development bundle id, ad hoc
//   bun scripts/build-helper.ts --sign "<identity>" [--keychain <file>] signed with that identity (release)
//
// macOS grants Accessibility and Screen Recording to the helper's signature: an ad-hoc build loses its grants at every
// rebuild, a build signed with a stable identity keeps them.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const PLUGIN_ROOT = resolve(import.meta.dir, "..");
export const RUNTIME_DIR = join(PLUGIN_ROOT, "runtime");
export const HELPER_DIR = join(PLUGIN_ROOT, "helper");
export const HELPER_APP = join(HELPER_DIR, "OpenSky Helper.app");

/** OpenSky's build-helper arguments for these options: always `--out` this plugin's `helper/`. */
export function buildArgs(o: { dev?: boolean; sign?: string; keychain?: string }): string[] {
  const args = ["--out", HELPER_DIR];
  if (o.dev === true) args.push("--dev");
  if (o.sign !== undefined) args.push("--sign", o.sign);
  if (o.keychain !== undefined) args.push("--keychain", resolve(o.keychain));
  return args;
}

export function parse(argv: readonly string[]): { dev?: boolean; sign?: string; keychain?: string } {
  const o: { dev?: boolean; sign?: string; keychain?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = (): string => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--dev") o.dev = true;
    else if (a === "--sign") o.sign = value();
    else if (a === "--keychain") o.keychain = value();
    else throw new Error(`unknown argument ${a}`);
  }
  if (o.keychain !== undefined && o.sign === undefined) throw new Error("--keychain goes with --sign <identity>");
  return o;
}

if (import.meta.main) {
  let o: ReturnType<typeof parse>;
  try {
    o = parse(process.argv.slice(2));
  } catch (err) {
    console.error(`build-helper: ${err instanceof Error ? err.message : String(err)}`);
    console.error("usage: bun scripts/build-helper.ts [--dev] [--sign <identity> [--keychain <file>]]");
    process.exit(64);
  }
  if (process.platform !== "darwin") {
    console.error("build-helper: OpenSky Helper.app is built on macOS");
    process.exit(1);
  }
  const script = join(RUNTIME_DIR, "scripts", "build-helper.mjs");
  if (!existsSync(script) || !existsSync(join(RUNTIME_DIR, "drivers", "macos", "SkyDriver.swift"))) {
    console.error("build-helper: the runtime isn't here; run scripts/fetch-runtime.ts first");
    process.exit(1);
  }
  mkdirSync(HELPER_DIR, { recursive: true });
  const r = spawnSync(process.execPath, [script, ...buildArgs(o)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
