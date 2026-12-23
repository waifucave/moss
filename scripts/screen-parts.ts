// The parts built into MOSS Screen (`part` in a bundled plugin's build file): another program's one Swift file, compiled under an entry of its own,
// `moss_part_<name>`, and linked into the app's executable (`buildScreenApp`), which runs it with `--part <name>`. macOS then sees one program with one pair
// of permissions. The source is the plugin's own pinned fetch, checked against its hash, into a folder of its own under dist/: the app is built the same way
// whether or not the plugins were staged before it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bundledPluginIds } from "./dev-plugin-stage";
import { declaredFor, fetchDeclared, FETCH_STAMP, HELPER_TARGET } from "./release/plugin-staging";

export interface ScreenPart { name: string; /** Its Swift file. */ source: string }

export async function screenParts(root: string, o: { plugins?: string; get?: typeof fetch; log?: (line: string) => void } = {}): Promise<ScreenPart[]> {
  const plugins = o.plugins ?? join(root, "plugins");
  const out: ScreenPart[] = [];
  for (const id of bundledPluginIds(plugins)) {
    for (const unit of declaredFor(join(plugins, id), HELPER_TARGET)) {
      if (unit.part === undefined) continue;
      const { name, source } = unit.part;
      const decl = unit.fetches.find((f) => source.startsWith(`${f.into}/`));
      let at = join(plugins, id, ...unit.base.split("/").filter(Boolean));
      if (decl !== undefined) {
        at = join(root, "dist", "screen-parts", decl.sha256);
        const stamp = join(at, ...decl.into.split("/"), FETCH_STAMP);
        if (!existsSync(stamp) || !readFileSync(stamp, "utf8").includes(decl.sha256)) {
          o.log?.(`the part ${name} of MOSS Screen: ${decl.url} (SHA-256 ${decl.sha256.slice(0, 12)}…)`);
          await fetchDeclared(at, decl, o.get);
        }
      }
      const file = join(at, ...source.split("/"));
      if (!existsSync(file)) throw new Error(`${id}/${unit.base}: the part ${name}'s source ${source} isn't there`);
      if (out.some((p) => p.name === name)) throw new Error(`two plugins bring a part named ${name}`);
      out.push({ name, source: file });
    }
  }
  return out;
}
