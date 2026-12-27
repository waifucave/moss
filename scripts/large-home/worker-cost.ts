// Compare the source worker with the single-entry bundle shipped in the
// executable, or two bundles with the same catalog in two different forms.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { report } from "./meter";

const profile = process.env.FULL_WINDOW_SCENES === "compare-catalog";
const after = process.argv[2] === "after";
if (process.platform !== "darwin" || process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    !process.env.RUNNER_TEMP || (!after && !profile) ||
    realpathSync(process.cwd()) !== join(realpathSync(process.env.RUNNER_TEMP), after ? "compare-after" : "compare-before")) throw new Error("comparison runner only");

// Both clocks are in the worker itself. Emit only times, on its first output.
// No writes to installed packages, no change to validation or to the host file.
let sections = 0;
const mark = (key: string) => `(globalThis.costMs ??= {}).${key} = Math.round(performance.now());\n`;
const build = await Bun.build({ entrypoints: ["packages/cli/src/embedded-worker.source.ts"], target: "bun", metafile: true,
  plugins: !profile ? [] : [{ name: "worker-start", setup(b) {
    b.onLoad({ filter: /clover-(agent-runtime|provider-catalog)\/dist\/index[^/]*\.js$/ }, async ({ path }) => {
      let js = await Bun.file(path).text();
      const before = (key: string, match: string) => {
        if (js.split(match).length !== 2) throw new Error("worker clock missing: " + key);
        js = js.replace(match, () => mark(key) + match);
      };
      if (js.includes("var catalog_default = {")) {
        sections++;
        if (after) {
          const { loadCatalog } = await import(path);
          const data = JSON.stringify(loadCatalog());
          const start = js.indexOf("var catalog_default = {"), end = js.indexOf("// generated/rejections.json", start);
          if (end < 0 || !js.slice(start, end).trimEnd().endsWith("};")) throw new Error("catalog boundary");
          js = js.slice(0, start) + `var catalog_default = JSON.parse(${JSON.stringify(data)});\n` + js.slice(end);
        }
        before("literal", "var catalog_default = ");
        before("created", "var rejections_default = ");
        before("checkBuiltIn", "const result = validateCatalog(catalog_default);");
        before("builtIn", "cached = result.catalog;");
      } else if (js.includes("function readHostCatalog(")) {
        sections++;
        before("settings", "const resolved = await resolveSettingsDetailed(");
        before("host", "const modelProviders = config.modelProviders !==");
        before("checkFile", "const result = validateCatalog(json);");
        before("provider", "const providerWiring = buildSessionProvider(");
      } else if (js.includes("function runEmbeddedSession2(")) {
        sections++;
        before("session", "let releaseBrokerRequirement;");
        before("resumed", "const childWinterHome = resolveProductionWinterHome2");
        before("wiring", "const wiring = await buildProductionWiring(");
        before("wired", "const provider = wiring.providerWiring.provider;");
        before("engine", "const code = await runEngine2(");
        js = js.replace("if (isSyntheticAbortAck(frame))", s =>
          `if (globalThis.costMs.first === undefined) { ${mark("first")}globalThis.postMessage({kind:"study",ms:globalThis.costMs}); }\n` + s);
      } else return;
      return { contents: js, loader: "js" };
    });
  } }],
});
const out = build.outputs[0];
if (!build.success || !build.metafile || build.outputs.length !== 1 || !out) throw new Error("worker bundle failed");
const groups = new Map<string, { bytes: number; paths: number }>();
for (const [file, input] of Object.entries(build.metafile.inputs)) {
  const name = file.split("/node_modules/").at(-1)?.replace(/^node_modules\//, "");
  const group = name?.match(/^(@[^/]+\/[^/]+|[^/]+)/)?.[0] ?? "other";
  const g = groups.get(group) ?? { paths: 0, bytes: 0 };
  g.paths++; g.bytes += input.bytes;
  groups.set(group, g);
}
report("bundle", { bytes: out.size, inputs: Object.keys(build.metafile.inputs).length });
for (const [name, group] of [...groups].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 15)) {
  report("module", { name, ...group });
}
const folder = "packages/core/src/runtime-sdk";
if (profile) {
  if (sections !== 3) throw new Error("worker clock count " + sections);
  const file = join(folder, "embedded.ts");
  const source = await Bun.file(file).text();
  const line = "if (!EMBEDDED_BEGINS.heard(m)) return false;";
  if (source.split(line).length !== 2) throw new Error("worker handoff");
  await Bun.write(file, source.replace(line, 'if (m?.kind === "study") log("worker clocks " + JSON.stringify(m.ms));\n' + line));
}
await Bun.write(join(folder, "worker-comparison.mjs"), out);
await Bun.write(join(folder, "embedded-worker-entry.ts"), 'import "./worker-comparison.mjs";\n');
