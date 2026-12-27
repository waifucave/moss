// The release repository's workflow (vendor/craft/release/release.yml) builds exactly as craft-build.yml does: the same
// toolchain, the same steps by name with the same commands and actions. A change to one without the other fails here.
// Nothing here fetches or builds.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { MOVED, SAME_PATHS } from "./export-release-repo";
import { readPins, ROOT } from "./prepare";

interface Step { name?: string; uses?: string; run?: string; with?: Record<string, unknown>; "working-directory"?: string }
interface Workflow { env: Record<string, string>; jobs: Record<string, { steps: Step[]; "runs-on": string }>; permissions: Record<string, string> }

const read = (p: string): Workflow => Bun.YAML.parse(readFileSync(join(ROOT, p), "utf8")) as Workflow;
const build = read(".github/workflows/craft-build.yml");
const release = read("vendor/craft/release/release.yml");

/** A step as it builds: what it runs and where, the action it uses and with what (a cache step's key aside). */
const shape = (s: Step) => ({ run: s.run, uses: s.uses, dir: s["working-directory"], with: s.with });

describe("the release workflow builds as craft-build does", () => {
  test("the same toolchain and Trunk", () => {
    for (const k of ["RUST_TOOLCHAIN", "TRUNK_VERSION", "CARGO_NET_GIT_FETCH_WITH_CLI"]) expect(release.env[k]).toBe(build.env[k]!);
  });

  for (const job of ["web", "cli"]) {
    test(`${job}: every build step craft-build has is in the release, unchanged and on the same runner`, () => {
      const mine = new Map(release.jobs[job]!.steps.filter((s) => s.name !== undefined).map((s) => [s.name!, s]));
      const theirs = build.jobs[job]!.steps.filter((s) => s.name !== undefined && !/digests|SHA-256/i.test(s.name));
      expect(theirs.length).toBeGreaterThan(3);
      for (const s of theirs) {
        // The web staging step zips for a size line in craft-build; the release zips in its own job.
        if (s.name === "What MOSS ships of it, and its size") continue;
        expect({ name: s.name, ...shape(mine.get(s.name!) ?? {}) }).toEqual({ name: s.name, ...shape(s) });
      }
      expect(release.jobs[job]!["runs-on"]).toBe(build.jobs[job]!["runs-on"]);
      // The unnamed steps (checkout, bun, the toolchain) use the same pinned actions.
      const uses = (w: Workflow) => w.jobs[job]!.steps.filter((s) => s.uses !== undefined && !s.uses.startsWith("Swatinem/") && !s.uses.startsWith("actions/upload-artifact")).map((s) => s.uses);
      expect(uses(release)).toEqual(uses(build));
    });
  }

  test("web: every pinned editor is built, each with the toolchain craft-build gives it", () => {
    const web = release.jobs.web as unknown as { strategy: { matrix: { editor: string[] } } };
    expect([...web.strategy.matrix.editor].sort()).toEqual(Object.keys(readPins().editors).sort());
    const toolchain = (w: Workflow) => w.jobs.web!.steps.find((s) => s.uses?.startsWith("dtolnay/rust-toolchain@"))?.with;
    expect(toolchain(release)).toEqual(toolchain(build)!);
  });

  test("only the tag's publish job may write, and it attests every file", () => {
    expect(release.permissions).toEqual({ contents: "read" });
    const publish = release.jobs.publish as unknown as { if: string; permissions: Record<string, string>; steps: Step[] };
    expect(publish.if).toContain("refs/tags/v");
    expect(publish.permissions).toEqual({ contents: "write", "id-token": "write", attestations: "write" });
    expect(publish.steps.some((s) => s.uses?.startsWith("actions/attest-build-provenance@"))).toBe(true);
    for (const [name, j] of Object.entries(release.jobs)) if (name !== "publish") expect((j as { permissions?: unknown }).permissions).toBeUndefined();
  });

  test("the picture check has its script and both Office themes in the exported tree", () => {
    expect(SAME_PATHS).toContain("scripts/craft/editor-pictures.mjs");
    for (const mode of ["light", "dark"]) {
      expect(MOVED[`plugins/office/test/fixtures/moss-theme-${mode}.json`]).toBe(`scripts/craft/fixtures/moss-theme-${mode}.json`);
    }
  });

  test("everything the release repository carries is in this repository", () => {
    for (const p of [...SAME_PATHS, ...Object.keys(MOVED)]) expect(existsSync(join(ROOT, p))).toBe(true);
  });
});

test("what an exported script imports or puts in an editor is exported with it", () => {
  const root = join(import.meta.dir, "../..");
  const carried = new Set<string>(SAME_PATHS);
  for (const path of SAME_PATHS.filter((p) => p.endsWith(".ts"))) {
    for (const [, from] of readFileSync(join(root, path), "utf8").matchAll(/^import .* from "(\.{1,2}\/[^"]+)";$/gm)) {
      const at = relative(root, resolve(root, dirname(path), from!));
      expect([...carried]).toContain(/\.(ts|json)$/.test(at) ? at : `${at}.ts`);
    }
  }
  for (const file of readdirSync(join(root, "vendor/craft/quiet"))) expect([...carried]).toContain(`vendor/craft/quiet/${file}`);
});
