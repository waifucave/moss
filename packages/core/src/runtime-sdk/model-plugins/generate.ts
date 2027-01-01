// The bundled model plugins, generated from the SDK's catalog (`bundled.ts` says what each holds). Owner: lane A.
//
//   scripts/pinned-bun packages/core/src/runtime-sdk/model-plugins/generate.ts          # check: exit 1 on a difference
//   scripts/pinned-bun packages/core/src/runtime-sdk/model-plugins/generate.ts --write  # rewrite the folders
//
// `test/runtime-sdk/model-plugins/bundled.test.ts` runs the check in the core suite, so CI fails while the committed plugins and the catalog
// disagree. Only `moss.json` and `catalog.json` are generated; a code plugin's `host/`, `package.json`, what a
// folder adds to its manifest itself (`moss.own.json`) and the rest are hand-written and left alone. A provider that leaves the catalog leaves a folder the check reports as
// stale; `--write` removes its two generated files.
//
// With them it checks and writes `services/shared/telemetry-models.ts`, the models a report of how fast they answer may name (`services/telemetry`),
// and `packages/plugin-sdk/src/family-models.ts`, the families of the models for pictures, voices, listening and talking (`model-families.ts` there reads it).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_PROVIDER_ID } from "../../local-model/address";
import { tenantKeyHelp, tenantSettings } from "./tenant";
import { bedrockSettings } from "./bedrock";
import { azureWebsocketHelp, takesWebSocket, websocketSettings } from "./websocket-switch";
import { CLAUDE_ON_GOOGLE, claudeOnGoogleManifest } from "./google-cloud";
import { GENERIC_ENDPOINT_ADAPTERS, loadCatalog, modelPluginForProvider, settingKeysOfTemplate, specialtyFamiliesOf, specialtyModelsOfFamily, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import { API_KEY_SECRET, BUNDLED_CHILDREN_DIR, CODE_PLUGINS, keyPlacementFor, modelPluginFolder, type AuthEntry } from "./bundled";

/** The files one provider's plugin holds, by path inside its folder. */
export type GeneratedFiles = Record<"moss.json" | "catalog.json", string>;

/**
 * Characters a reader can't see (bidi controls, zero-width ones, tags, variation selectors, the shell gallery's own
 * list): written as `\u` escapes, which parse to the same string, so no committed file holds one raw. The catalog's
 * vendor text carries some (an emoji's variation selector).
 */
const HIDDEN = /[\u00AD\u061C\u115F\u1160\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;
const escapeHidden = (text: string): string =>
  text.replace(HIDDEN, (c) => [...c].map((ch) => {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0xffff) return `\\u${cp.toString(16).toUpperCase().padStart(4, "0")}`;
    const v = cp - 0x10000;
    return `\\u${(0xd800 + (v >> 10)).toString(16).toUpperCase()}\\u${(0xdc00 + (v & 0x3ff)).toString(16).toUpperCase()}`;
  }).join(""));
const json = (value: unknown): string => `${escapeHidden(JSON.stringify(value, null, 2))}\n`;

/** The `auth` a declarative provider declares: its API key, or nothing for a sign-in the core runs by a flow of its own. */
function declarativeAuth(provider: string, authKinds: readonly string[], protocol: keyof typeof GENERIC_ENDPOINT_ADAPTERS, name: string): AuthEntry[] {
  if (!authKinds.includes("api-key")) return [];
  const placement = keyPlacementFor(provider, protocol);
  return [{ method: "api-key", secret: API_KEY_SECRET, help: tenantKeyHelp[provider] ?? `Your ${name} API key. MOSS keeps it in your credential store and adds it to ${name}'s requests itself.`, ...(placement !== undefined ? { placement } : {}) }];
}

/** A URL's authority when it takes labels from settings (`${setting:resource}.services.ai.azure.com`). */
function settingAuthority(url: string): string | undefined {
  const authority = /^https?:\/\/([^/?#]*)/i.exec(url)?.[1];
  return authority?.includes("${setting:") ? authority : undefined;
}

/** What a plugin's folder adds to its generated manifest, written by hand (`bundled.ts`, "WHAT A PLUGIN ADDS ITSELF"). */
interface OwnPart {
  description?: string;
  engines?: Record<string, string>;
  host?: Record<string, unknown>;
  capabilities?: string[];
  /** Beside the generated ones, for what only its host half needs. */
  settings?: Record<string, unknown>;
  contributes?: Record<string, unknown>;
}
const OWN_KEYS = ["description", "engines", "host", "capabilities", "settings", "contributes"];

function ownPart(providerId: string): OwnPart {
  const path = join(BUNDLED_CHILDREN_DIR, modelPluginFolder(providerId), "moss.own.json");
  if (!existsSync(path)) return {};
  const own = JSON.parse(readFileSync(path, "utf8")) as OwnPart;
  const other = Object.keys(own).find((k) => !OWN_KEYS.includes(k)) ?? (own.contributes?.models !== undefined ? "contributes.models" : undefined);
  if (other !== undefined) throw new Error(`${path}: ${other} is generated, not the folder's to say`);
  return own;
}

/** Claude on Bedrock has a row for each place it can run in (`global.`, `eu.`, a single region ...). A person sees each model once: the row that
 *  picks the place by itself, else the global one, else the only one there is. A model that names a row left out here as its successor names the one
 *  that stays. The others are in the SDK's catalog alone. */
export function oncePerModel<T extends { key: string; displayName: string; successor?: { value: string } }>(rows: readonly T[]): T[] {
  const placed = / \(Bedrock · ([^)]+)\)$/, rank = (r: T): number => ["Automatic", "Global"].indexOf(placed.exec(r.displayName)?.[1] ?? "") >>> 0;
  const model = (r: T): string => r.displayName.replace(placed, ""), id = (r: T): string => r.key.slice(r.key.indexOf("/") + 1);
  const best = new Map<string, T>(), stays = new Map<string, string>();
  for (const r of rows) if (placed.test(r.displayName)) { const was = best.get(model(r)); if (was === undefined || rank(r) < rank(was)) best.set(model(r), r); }
  for (const r of rows) if (placed.test(r.displayName)) stays.set(id(r), id(best.get(model(r))!));
  return rows.filter((r) => !placed.test(r.displayName) || best.get(model(r)) === r).map((r) => ({ ...r, displayName: r.displayName.replace(placed, " (Bedrock)"),
    ...(r.successor === undefined ? {} : { successor: { ...r.successor, value: stays.get(r.successor.value) ?? r.successor.value } }) }));
}

/** One provider's plugin files. */
export function modelPluginFiles(catalog: WinterCatalog, providerId: string): GeneratedFiles {
  const provider = catalog.providers.find((p) => p.id === providerId);
  if (provider === undefined) throw new Error(`no provider ${providerId}`);
  const { entry, file } = modelPluginForProvider(catalog, providerId);
  const name = provider.displayName;
  const code = CODE_PLUGINS[providerId];
  const own = ownPart(providerId);
  let manifest: Record<string, unknown>;
  if (entry.endpoint !== undefined) {
    if (code !== undefined) throw new Error(`${providerId} is on a generic adapter, so it is no code plugin`);
    const keys = provider.endpointTemplate !== undefined && provider.defaultEndpoints["api"] === undefined ? settingKeysOfTemplate(provider.endpointTemplate) : [];
    // An endpoint whose host takes labels from settings names that host as a `network:` host (#187's review), so the
    // OK shows it and the key reaches only it.
    const authority = settingAuthority(entry.endpoint.baseUrl);
    const capabilities = [...new Set([...(authority !== undefined ? [`network:${authority}`] : []), ...(own.capabilities ?? [])])];
    manifest = {
      manifest: 1,
      name,
      description: own.description ?? `${name}'s models, on its ${entry.endpoint.protocol} endpoint. Generated from the SDK's catalog.`,
      ...(own.engines !== undefined ? { engines: own.engines } : {}),
      ...(own.host !== undefined ? { host: own.host } : {}),
      ...(providerId === "azure-anthropic" || providerId === "alibaba-us" || providerId === "cloudflare-workers-ai" || providerId === "snowflake-cortex" ? { settings: tenantSettings[providerId] } : keys.length > 0 || takesWebSocket(provider) || own.settings !== undefined
        ? { settings: { ...Object.fromEntries(keys.map((k) => [k, { type: "string", title: k, description: `Your ${name} ${k}, as its endpoint names it (${provider.endpointTemplate}).`, required: true }])), ...(takesWebSocket(provider) ? websocketSettings : {}), ...own.settings } }
        : {}),
      ...(capabilities.length > 0 ? { capabilities } : {}),
      contributes: { models: [{ provider: providerId, name, catalog: "catalog.json", auth: declarativeAuth(provider.id, provider.authKinds, entry.endpoint.protocol, name), endpoint: entry.endpoint }], ...own.contributes },
    };
  } else {
    if (code === undefined) throw new Error(`${providerId} runs on ${provider.adapterId}, a code plugin's adapter, and bundled.ts has no template for it`);
    const azure = { ...tenantSettings["azure-openai"], websocket: { ...websocketSettings.websocket, description: azureWebsocketHelp } };
    manifest = {
      manifest: 1,
      name,
      description: own.description ?? `${name}'s models, through its own adapter. Generated from the SDK's catalog; its host module is hand-written.`,
      engines: { moss: "^1.0.0" },
      ...(providerId === "azure-openai" ? { settings: azure } : takesWebSocket(provider) ? { settings: websocketSettings } : {}),
      ...(own.settings !== undefined ? { settings: { ...(providerId === "azure-openai" ? azure : {}), ...own.settings } } : {}),
      ...(providerId === "bedrock" ? { settings: bedrockSettings } : {}),
      ...(providerId === CLAUDE_ON_GOOGLE ? claudeOnGoogleManifest : {}),
      host: { entry: "host/index.ts", runtime: "bun", ...(code.process !== undefined ? { process: code.process } : {}) },
      capabilities: [...new Set([...code.capabilities, ...(own.capabilities ?? [])])],
      contributes: { models: [{ provider: providerId, name, catalog: "catalog.json", auth: code.auth, adapter: entry.adapter }], ...own.contributes },
    };
  }
  return { "moss.json": json(manifest), "catalog.json": json(providerId === "bedrock" ? { ...file, rows: oncePerModel(file.rows) } : file) };
}

/** Every provider's plugin files, by folder name. */
export function generateModelPlugins(catalog: WinterCatalog = loadCatalog()): Map<string, GeneratedFiles> {
  const out = new Map<string, GeneratedFiles>();
  // The model MOSS runs itself is the core's own (`local-model/`), never a plugin somebody could remove.
  for (const p of catalog.providers) if (p.id !== LOCAL_PROVIDER_ID) out.set(modelPluginFolder(p.id), modelPluginFiles(catalog, p.id));
  return out;
}

/** Model plugins the SDK's catalog doesn't know, written by hand whole: MOSS Cloud, MOSS's own service. */
const HAND_WRITTEN: ReadonlySet<string> = new Set(["model-moss-cloud"]);

export interface ModelPluginDrift {
  folder: string;
  file: string;
  problem: "missing" | "differs" | "stale";
}

/** How the folders under `dir` differ from what the catalog generates. Empty when they match. */
export function checkModelPlugins(dir: string = BUNDLED_CHILDREN_DIR, catalog: WinterCatalog = loadCatalog()): ModelPluginDrift[] {
  const drift: ModelPluginDrift[] = [];
  const generated = generateModelPlugins(catalog);
  for (const [folder, files] of generated) {
    for (const [file, content] of Object.entries(files)) {
      const path = join(dir, folder, file);
      if (!existsSync(path)) drift.push({ folder, file, problem: "missing" });
      else if (readFileSync(path, "utf8") !== content) drift.push({ folder, file, problem: "differs" });
    }
  }
  for (const folder of existsSync(dir) ? readdirSync(dir) : []) {
    if (!folder.startsWith("model-") || generated.has(folder) || HAND_WRITTEN.has(folder)) continue;
    for (const file of ["moss.json", "catalog.json"]) if (existsSync(join(dir, folder, file))) drift.push({ folder, file, problem: "stale" });
  }
  return drift;
}

/** Where the reporting's list of models is. */
export const TELEMETRY_MODELS_FILE = join(BUNDLED_CHILDREN_DIR, "..", "..", "..", "services", "shared", "telemetry-models.ts");
const mossCloud = (): string[] => (JSON.parse(readFileSync(join(BUNDLED_CHILDREN_DIR, "model-moss-cloud", "catalog.json"), "utf8")) as { rows: { key: string }[] }).rows.map((r) => r.key);

/** The models of MOSS's own catalog by provider. A server on the person's own computer has none: what runs there is theirs. */
export function telemetryModels(catalog: WinterCatalog = loadCatalog(), others: readonly string[] = mossCloud()): string {
  const own = new Set(catalog.providers.filter((p) => p.authKinds.includes("local-none") || p.id === LOCAL_PROVIDER_ID).map((p) => p.id));
  const by = new Map<string, string[]>();
  for (const key of [...catalog.models.map((m) => m.key), ...others].sort()) {
    const slash = key.indexOf("/"), provider = key.slice(0, slash);
    if (!own.has(provider)) by.set(provider, [...by.get(provider) ?? [], key.slice(slash + 1)]);
  }
  return `// Generated by packages/core/src/runtime-sdk/model-plugins/generate.ts from MOSS's own model catalog. Don't edit it by hand.
// A report of how fast models answer names only these; both ends turn any other into "other" (telemetry.ts).
export const catalogModels: Readonly<Record<string, string>> = {
${[...by].map(([provider, ids]) => `  ${JSON.stringify(provider)}: ${JSON.stringify(ids.join(" "))},`).join("\n")}
};
`;
}

/** Where the families of the models that are no language models are: a plugin's host half reads them there, as the catalog itself is ten megabytes. */
export const FAMILY_MODELS_FILE = join(BUNDLED_CHILDREN_DIR, "..", "..", "..", "packages", "plugin-sdk", "src", "family-models.ts");

/** Each kind's families in the catalog's order, each with its models newest first and who serves them (`<provider>/<its id there>`). */
export function familyModels(): string {
  const kinds = (["image", "voice", "speech", "conversation"] as const).map((kind) => {
    const rows = specialtyFamiliesOf(kind).map((f) => {
      const models = new Map<string, string[]>();
      for (const m of specialtyModelsOfFamily(kind, f.id)) models.set(m.canonicalModelId, [...models.get(m.canonicalModelId) ?? [], m.id]);
      return `    { id: ${JSON.stringify(f.id)}, name: ${JSON.stringify(f.displayName)}, maker: ${JSON.stringify(f.vendor)}, models: ${JSON.stringify(Object.fromEntries(models))} },`;
    });
    return `  ${kind}: [\n${rows.join("\n")}\n  ],`;
  });
  return `// Generated by packages/core/src/runtime-sdk/model-plugins/generate.ts from MOSS's own model catalog. Don't edit it by hand.
export interface FamilyRow { id: string; name: string; maker: string; /** By the model's own id: who serves it. */ models: Readonly<Record<string, readonly string[]>> }
export const FAMILY_MODELS: Readonly<Record<"image" | "voice" | "speech" | "conversation", readonly FamilyRow[]>> = {
${kinds.join("\n")}
};
`;
}

/** Rewrites the generated files under `dir`; returns what changed. */
export function writeModelPlugins(dir: string = BUNDLED_CHILDREN_DIR, catalog: WinterCatalog = loadCatalog()): ModelPluginDrift[] {
  const drift = checkModelPlugins(dir, catalog);
  const generated = generateModelPlugins(catalog);
  for (const d of drift) {
    const path = join(dir, d.folder, d.file);
    if (d.problem === "stale") {
      rmSync(path, { force: true });
      continue;
    }
    mkdirSync(join(dir, d.folder), { recursive: true });
    writeFileSync(path, generated.get(d.folder)![d.file as keyof GeneratedFiles]);
  }
  return drift;
}

if (import.meta.main) {
  const write = process.argv.includes("--write");
  const drift = write ? writeModelPlugins() : checkModelPlugins();
  for (const [path, folder, file, content] of [[TELEMETRY_MODELS_FILE, "services/shared", "telemetry-models.ts", telemetryModels()], [FAMILY_MODELS_FILE, "packages/plugin-sdk/src", "family-models.ts", familyModels()]] as const) {
    if (existsSync(path) && readFileSync(path, "utf8") === content) continue;
    drift.push({ folder, file, problem: "differs" });
    if (write) writeFileSync(path, content);
  }
  for (const d of drift) console.log(`${write ? "wrote" : d.problem}: ${d.folder}/${d.file}${write ? ` (${d.problem})` : ""}`);
  if (!write && drift.length > 0) {
    console.error(`${drift.length} generated file(s) differ from the SDK's catalog: run with --write`);
    process.exit(1);
  }
  console.log(write ? `${drift.length} file(s) written` : "the bundled model plugins match the SDK's catalog");
}
