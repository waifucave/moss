// The signing of a bundled plugins tree on macOS, and its checks (release/build.ts): every Mach-O file under its own
// identifier, a program a build file declares (plugin-staging.ts) with its entitlements, and a helper app a manifest
// declares (`helper.bin`, `helper.identifier`) as a bundle under that identifier, last, so nothing signed after it breaks
// its seal.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCodesignDisplay, signatureProblems, teamRequirement } from "./lib";
import { declaredExecutable, declaredFor, HELPER_TARGET, readManifest, unitsOf, type DeclaredExecutable } from "./plugin-staging";
import type { ShipTarget } from "../../packages/core/src/registry/ship";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** A helper app a staged or packaged plugins folder ships, by its path there (`<id>/…/<Name>.app`), with the bundle
 *  identifier its manifest declares (undefined when it declares none). */
export interface DeclaredHelper { app: string; identifier?: string }

/** The helper apps the manifests under a plugins folder (each top-level plugin and its children) name for macOS. */
export function declaredHelpers(pluginsDir: string): DeclaredHelper[] {
  const out: DeclaredHelper[] = [];
  if (!existsSync(pluginsDir)) return out;
  for (const id of readdirSync(pluginsDir).sort()) {
    const dir = join(pluginsDir, id);
    if (!existsSync(join(dir, "moss.json"))) continue;
    for (const base of unitsOf(dir)) {
      const m = readManifest(join(dir, ...base.split("/").filter(Boolean), "moss.json"));
      const helper = isObject(m.helper) ? m.helper : undefined;
      const bin = helper !== undefined && isObject(helper.bin) ? helper.bin[HELPER_TARGET] : undefined;
      if (typeof bin !== "string") continue;
      const identifier = helper !== undefined && isObject(helper.identifier) ? helper.identifier[HELPER_TARGET] : undefined;
      out.push({ app: `${id}/${base}${bin.replace(/^\.\//, "").replace(/\/+$/, "")}`, ...(typeof identifier === "string" ? { identifier } : {}) });
    }
  }
  return out;
}

/** The programs the build files under a repository's plugins folder declare for `target`, by their path in the
 *  plugins tree (`<id>/…`), with their entitlements. */
export function declaredExecutables(pluginsRoot: string, target: ShipTarget): DeclaredExecutable[] {
  const out: DeclaredExecutable[] = [];
  if (!existsSync(pluginsRoot)) return out;
  for (const id of readdirSync(pluginsRoot).sort()) {
    if (!existsSync(join(pluginsRoot, id, "moss.json"))) continue;
    for (const unit of declaredFor(join(pluginsRoot, id), target)) {
      for (const d of [...unit.fetches, ...unit.ciArtifacts]) for (const [p, e] of Object.entries(d.executables ?? {})) out.push(declaredExecutable(`${id}/${unit.base}${d.into}/${p}`, e));
      for (const p of unit.programs ?? []) out.push(declaredExecutable(`${id}/${unit.base}${p.out}`, {}));
      if (unit.helper !== undefined) out.push(declaredExecutable(`${id}/${unit.base}${unit.helper.app}`, { entitlements: unit.helper.entitlements ?? [] }));
    }
  }
  return out;
}

/** One codesign step for the plugins tree: a file or a helper app (`bundle`), its identifier and entitlement keys. */
export interface SignStep { path: string; identifier: string; entitlements: string[]; bundle: boolean }

/** Whether a path of the plugins tree keeps its publisher's signature: a declared program, or a file in a declared
 *  folder, with `sign: "publisher"`. */
export function publisherSigned(rel: string, executables: readonly DeclaredExecutable[]): boolean {
  return executables.some((e) => e.publisher !== undefined && (rel === e.file || rel.startsWith(`${e.file}/`)));
}

/** Whether a path of the plugins tree is inside one of the helper apps (whose seal its own signing makes). */
export function insideHelper(rel: string, helpers: readonly DeclaredHelper[]): boolean {
  return helpers.some((h) => rel.startsWith(`${h.app}/`));
}

/**
 * The plugins tree's signing, in order: every Mach-O file (`machO`, paths in the tree) outside a helper app, under
 * `identifierOf(path)` and with the entitlements a build file declares for it, then each helper app as a bundle under
 * its declared identifier and the entitlements its build file declares (last, so nothing signed after it breaks its seal). A helper with no identifier throws.
 */
export function pluginSigningPlan(machO: readonly string[], helpers: readonly DeclaredHelper[], executables: readonly DeclaredExecutable[], identifierOf: (rel: string) => string): SignStep[] {
  const steps: SignStep[] = [];
  for (const rel of machO) {
    if (insideHelper(rel, helpers) || publisherSigned(rel, executables)) continue;
    steps.push({ path: rel, identifier: identifierOf(rel), entitlements: executables.find((e) => e.file === rel)?.entitlements ?? [], bundle: false });
  }
  for (const h of helpers) {
    if (h.identifier === undefined) throw new Error(`plugins/${h.app}: its manifest names no helper.identifier, so it can't be signed as its own app`);
    steps.push({ path: h.app, identifier: h.identifier, entitlements: executables.find((e) => e.file === h.app)?.entitlements ?? [], bundle: true });
  }
  return steps;
}

/** An entitlements plist granting `keys`. */
export function entitlementsPlist(keys: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${keys.map((k) => `  <key>${k}</key>\n  <true/>`).join("\n")}
</dict>
</plist>
`;
}

/** Runs a command and answers its status and its output (stdout and stderr). */
export type Runner = (cmd: readonly string[]) => { status: number; out: string };

/**
 * A signed app's helper apps under `pluginsDir` (its Resources/plugins), each checked against its manifest: there, a
 * declared identifier, signed by `teamId` with the hardened runtime (and a timestamp but in `dev`) under that
 * identifier (`signatureProblems`, as the app's other binaries), its Info.plist's CFBundleIdentifier the same, and
 * `codesign --verify --strict` passing against the team's requirement on that identifier.
 */
export function helperAppProblems(label: string, pluginsDir: string, teamId: string, run: Runner, o: { dev?: boolean; testBuild?: boolean; helpers?: readonly DeclaredHelper[] } = {}): string[] {
  const problems: string[] = [];
  for (const h of o.helpers ?? declaredHelpers(pluginsDir)) {
    const name = `${label}'s plugins/${h.app}`;
    const path = join(pluginsDir, ...h.app.split("/"));
    if (!existsSync(path)) { problems.push(`${name} is missing`); continue; }
    if (h.identifier === undefined) { problems.push(`${name}: its manifest names no helper.identifier`); continue; }
    problems.push(...signatureProblems(name, parseCodesignDisplay(run(["codesign", "-dvvv", path]).out), teamId, h.identifier, { dev: o.dev === true, testBuild: o.testBuild === true }));
    const plist = run(["plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-", join(path, "Contents", "Info.plist")]);
    const bundleId = plist.status === 0 ? plist.out.trim() : "(none)";
    if (bundleId !== h.identifier) problems.push(`${name}'s Info.plist names the bundle ${bundleId}, not ${h.identifier}`);
    const strict = run(["codesign", "--verify", "--strict", "--verbose=2", `-R=${teamRequirement(h.identifier, teamId)}`, path]);
    if (strict.status !== 0) problems.push(`codesign --verify --strict against the team's requirement refuses ${name}: ${strict.out.trim().slice(0, 300)}`);
  }
  return problems;
}

/**
 * Signs a plugins tree in `pluginSigningPlan`'s order through `sign` (the caller's codesign arguments: a release's
 * identity, a dev build's, or ad hoc), handing it an entitlements file for a program that declares any (written to a
 * temporary folder, removed after). Answers the steps.
 */
export function signPluginTree(pluginsDir: string, machO: readonly string[], executables: readonly DeclaredExecutable[], identifierOf: (rel: string) => string, sign: (path: string, identifier: string, entitlements: string | undefined, step: SignStep) => void): SignStep[] {
  const steps = pluginSigningPlan(machO, declaredHelpers(pluginsDir), executables, identifierOf);
  const work = mkdtempSync(join(tmpdir(), "moss-plugin-entitlements-"));
  try {
    steps.forEach((step, i) => {
      let file: string | undefined;
      if (step.entitlements.length > 0) {
        file = join(work, `${i}.entitlements`);
        writeFileSync(file, entitlementsPlist(step.entitlements));
      }
      sign(join(pluginsDir, ...step.path.split("/")), step.identifier, file, step);
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return steps;
}

/** A plugins tree's declared programs whose signature doesn't carry exactly the entitlements their build file
 *  declares (`have` reads one file's entitlement keys). */
export function executableEntitlementProblems(label: string, executables: readonly DeclaredExecutable[], have: (rel: string) => string[] | undefined): string[] {
  const problems: string[] = [];
  for (const e of executables.filter((x) => x.publisher === undefined)) {
    const keys = have(e.file);
    if (keys === undefined) problems.push(`${label}'s plugins/${e.file} is missing`);
    else if ([...keys].sort().join(",") !== [...e.entitlements].sort().join(",")) problems.push(`${label}'s plugins/${e.file} has the entitlements [${keys.join(", ")}], not [${e.entitlements.join(", ")}]`);
  }
  return problems;
}

/** The programs that keep their publisher's signature (each Mach-O file of `machO` a declared one is, or holds), each
 *  checked as notarization holds it: signed by the declared team, with the hardened runtime and a secure timestamp,
 *  and `codesign --verify --strict` passing. */
export function publisherSignatureProblems(label: string, pluginsDir: string, executables: readonly DeclaredExecutable[], machO: readonly string[], run: Runner): string[] {
  const problems: string[] = [];
  for (const e of executables.filter((x) => x.publisher !== undefined)) {
    const files = machO.filter((rel) => rel === e.file || rel.startsWith(`${e.file}/`));
    if (files.length === 0) { problems.push(`${label}'s plugins/${e.file} holds no program`); continue; }
    for (const rel of files) {
      const path = join(pluginsDir, ...rel.split("/"));
      problems.push(...publisherDisplayProblems(`${label}'s plugins/${rel}`, run(["codesign", "-dvvv", path]).out, e.publisher!));
      const strict = run(["codesign", "--verify", "--strict", "--verbose=2", path]);
      if (strict.status !== 0) problems.push(`codesign --verify --strict refuses ${label}'s plugins/${rel}: ${strict.out.trim().slice(0, 300)}`);
    }
  }
  return problems;
}

/** What notarization asks of a file another publisher signed, read from its `codesign -dvvv`: a Developer ID
 *  Application authority, the declared team, the hardened runtime and a secure timestamp. */
export function publisherDisplayProblems(name: string, display: string, team: string): string[] {
  const problems = signatureProblems(name, parseCodesignDisplay(display), team);
  if (!/^Authority=Developer ID Application: /m.test(display)) problems.push(`${name} has no Developer ID Application authority`);
  return problems;
}
