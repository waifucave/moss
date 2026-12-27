// Compare the source worker with the same single-entry bundle that ships
// inside the executable. Only the disposable "after" checkout is changed.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { report } from "./meter";

if (process.platform !== "darwin" || process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    !process.env.RUNNER_TEMP || realpathSync(process.cwd()) !== join(realpathSync(process.env.RUNNER_TEMP), "compare-after")) throw new Error("comparison runner only");

const build = await Bun.build({ entrypoints: ["packages/cli/src/embedded-worker.source.ts"], target: "bun", metafile: true });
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
await Bun.write(join(folder, "worker-comparison.mjs"), out);
await Bun.write(join(folder, "embedded-worker-entry.ts"), 'import "./worker-comparison.mjs";\n');
