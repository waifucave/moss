import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The same React singletons and plugin hooks for any isolated plugin document. */
export async function buildLayerModules(root: string, out: string, layerOut: string, sdkUi: string,
  browser: Partial<Parameters<typeof Bun.build>[0]>, externals: readonly string[],
  build: (options: Parameters<typeof Bun.build>[0], what: string) => Promise<void>): Promise<void> {
  // ---- React, once per layer: one bundle, and a module per specifier with React's own export names ----
  const vendorTmp = join(out, "vendor-src");
  mkdirSync(join(layerOut, "vendor"), { recursive: true });
  mkdirSync(vendorTmp, { recursive: true });
  writeFileSync(join(vendorTmp, "react-all.ts"), [
    'import * as React from "react";',
    'import * as JSX from "react/jsx-runtime";',
    'import * as ReactDOM from "react-dom";',
    'import * as Client from "react-dom/client";',
    "export { React, JSX, ReactDOM, Client };",
  ].join("\n"));
  await build({ ...browser, entrypoints: [join(vendorTmp, "react-all.ts")], outdir: join(layerOut, "vendor"), root: vendorTmp }, "React");
  const require = (await import("node:module")).createRequire(join(root, "package.json"));
  const VENDOR: Record<string, [string, string]> = {
    "react.js": ["React", "react"],
    "react-jsx-runtime.js": ["JSX", "react/jsx-runtime"],
    "react-dom.js": ["ReactDOM", "react-dom"],
    "react-dom-client.js": ["Client", "react-dom/client"],
  };
  for (const [file, [name, spec]] of Object.entries(VENDOR)) {
    process.env.NODE_ENV = "production";
    const keys = Object.keys(require(spec) as object).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== "default");
    writeFileSync(join(layerOut, "vendor", file), [
      `import { ${name} as M } from "./react-all.js";`,
      "const R = M.default ?? M;",
      "export default R;",
      `export const { ${keys.join(", ")} } = R;`,
    ].join("\n") + "\n");
  }
  rmSync(vendorTmp, { recursive: true, force: true });

  await build({ ...browser, entrypoints: [sdkUi], outdir: layerOut, naming: "sdk-ui.[ext]", external: externals.filter((n) => n !== "@waifucave/moss-plugin-sdk/ui") }, "the UI API");
}
