// The licence of every JavaScript package the Windows package carries (lane WM, step 1 of the WinFsp FLOSS check).
//   bun licences.ts tree <dir> <label>       every package.json under <dir>'s node_modules folders
//   bun licences.ts meta <metafile> <label>  every package a bundle's metafile took input from
// One line per package: `[lic] <label>|<name>|<version>|<licence>|<FLOSS: yes|no|check>`, then a count per licence.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";

const FLOSS = new Set([
  "MIT", "MIT-0", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "BlueOak-1.0.0", "MPL-2.0", "Unlicense",
  "CC0-1.0", "Python-2.0", "Zlib", "WTFPL", "Artistic-2.0", "LGPL-2.1", "LGPL-2.1-only", "LGPL-2.1-or-later", "LGPL-3.0",
  "LGPL-3.0-only", "LGPL-3.0-or-later", "GPL-2.0", "GPL-2.0-only", "GPL-2.0-or-later", "GPL-3.0", "GPL-3.0-only",
  "GPL-3.0-or-later", "EPL-2.0", "BSL-1.0", "PSF-2.0", "X11", "Unicode-DFS-2016", "Unicode-3.0", "W3C", "AFL-2.1",
]);

function licenceOf(pkg: Record<string, unknown>): string {
  const l = pkg.license ?? pkg.licenses;
  if (typeof l === "string") return l;
  if (Array.isArray(l)) return l.map((x) => (typeof x === "string" ? x : (x as { type?: string }).type ?? "?")).join(" OR ");
  if (l && typeof l === "object") return (l as { type?: string }).type ?? "?";
  return "(none)";
}

function floss(expr: string): "yes" | "no" | "check" {
  const e = expr.replace(/[()]/g, " ").trim();
  if (e === "(none)" || /UNLICENSED|SEE LICEN[CS]E/i.test(e)) return "check";
  const any = e.split(/\s+OR\s+/i).some((alt) => alt.split(/\s+AND\s+/i).every((id) => FLOSS.has(id.trim().replace(/\+$/, ""))));
  return any ? "yes" : "check";
}

const seen = new Map<string, { version: string; licence: string }>();
function add(dir: string): void {
  const f = join(dir, "package.json");
  if (!existsSync(f)) return;
  let pkg: Record<string, unknown>;
  try { pkg = JSON.parse(readFileSync(f, "utf8")); } catch { return; }
  if (typeof pkg.name !== "string") return;
  const key = `${pkg.name}@${String(pkg.version ?? "")}`;
  if (!seen.has(key)) seen.set(key, { version: String(pkg.version ?? ""), licence: licenceOf(pkg) });
}

function walkTree(root: string): void {
  const stack = [root];
  while (stack.length > 0) {
    const d = stack.pop()!;
    let names: string[];
    try { names = readdirSync(d); } catch { continue; }
    for (const n of names) {
      const p = join(d, n);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (!st.isDirectory()) continue;
      if (n === "node_modules") {
        for (const m of readdirSync(p)) {
          if (m.startsWith("@")) { for (const s of readdirSync(join(p, m))) { add(join(p, m, s)); stack.push(join(p, m, s)); } }
          else if (!m.startsWith(".")) { add(join(p, m)); stack.push(join(p, m)); }
        }
      } else stack.push(p);
    }
  }
}

function fromMeta(file: string): void {
  const meta = JSON.parse(readFileSync(file, "utf8")) as { inputs: Record<string, unknown> };
  for (const input of Object.keys(meta.inputs)) {
    const norm = input.split(/[\\/]/).join(sep);
    const i = norm.lastIndexOf(`node_modules${sep}`);
    if (i < 0) continue;
    const rest = norm.slice(i + 13).split(sep);
    const name = rest[0]!.startsWith("@") ? `${rest[0]}${sep}${rest[1]}` : rest[0]!;
    // The metafile's paths are relative to the working folder.
    const base = norm.slice(0, i + 13);
    add(join(isAbsolute(base) ? base : join(process.cwd(), base), name));
  }
}

const [mode, arg, label] = process.argv.slice(2);
if (mode === "tree") walkTree(arg!);
else if (mode === "meta") fromMeta(arg!);
else { console.error("usage: licences.ts tree|meta <path> <label>"); process.exit(2); }
const counts = new Map<string, number>();
for (const [key, v] of [...seen].sort()) {
  const name = key.slice(0, key.lastIndexOf("@"));
  const f = floss(v.licence);
  console.log(`[lic] ${label}|${name}|${v.version}|${v.licence}|${f}`);
  counts.set(`${v.licence} (${f})`, (counts.get(`${v.licence} (${f})`) ?? 0) + 1);
}
console.log(`[lic-sum] ${label}|packages=${seen.size}|${[...counts].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l}:${n}`).join(", ")}`);
