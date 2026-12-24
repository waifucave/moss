// scripts/ci/kept-files.sh: what a job keeps for another is checked when it arrives, fetched once more where it was cut short, and never installed short.
// And every job that installs our packages from another job's archive goes through it.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "kept-files.sh");
const root = mkdtempSync(join(tmpdir(), "kept-files-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(...args: string[]): { code: number; out: string; again: string | undefined } {
  const output = join(root, "output");
  writeFileSync(output, "");
  const r = Bun.spawnSync(["bash", script, ...args], { env: { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: output }, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? -1, out: `${r.stdout.toString()}${r.stderr.toString()}`, again: /^again=(.*)$/m.exec(readFileSync(output, "utf8"))?.[1] };
}
/** A folder as it is after the download: two archives, whole. */
function arrived(name: string): string {
  const d = join(root, name);
  mkdirSync(d);
  for (const [f, n] of [["moss_1_arm64.deb", 5000], ["moss-code_1_arm64.deb", 4000], ["MOSS-1.AppImage", 3000]] as const) writeFileSync(join(d, f), Buffer.alloc(n, f));
  expect(run("list", "debs", join(d, "moss_1_arm64.deb"), join(d, "moss-code_1_arm64.deb")).code).toBe(0);
  expect(run("list", "others", join(d, "MOSS-1.AppImage")).code).toBe(0);
  return d;
}

describe("the packages one job builds and another installs", () => {
  test("whole: nothing is fetched again", () => {
    const d = arrived("whole");
    expect(run("check", d, "debs", "others")).toMatchObject({ code: 0, again: "" });
    expect(run("whole", d, "debs", "others").code).toBe(0);
  });

  test("one file cut short: said with both sizes, removed, and only its archive is fetched again; still short after that, the job ends", () => {
    const d = arrived("short");
    truncateSync(join(d, "moss_1_arm64.deb"), 3900);
    const r = run("check", d, "debs", "others");
    expect(r).toMatchObject({ code: 0, again: "debs" });
    expect(r.out).toContain("moss_1_arm64.deb arrived with 3900 of 5000 bytes");
    expect(readdirSync(d)).not.toContain("moss_1_arm64.deb");
    const second = run("whole", d, "debs", "others");
    expect(second.code).toBe(1);
    expect(second.out).toContain("::error::kept-files: debs did not arrive whole");
  });

  test("the right size with other content, and an archive whose list didn't arrive: both are fetched again, in one pattern", () => {
    const d = arrived("other");
    writeFileSync(join(d, "moss_1_arm64.deb"), Buffer.alloc(5000, "x"));
    rmSync(join(d, "others.sha256"));
    expect(run("check", d, "debs", "others")).toMatchObject({ code: 0, again: "{debs,others}" });
  });

  test("a list names files that are there", () => {
    expect(run("list", "debs", join(root, "none.deb")).code).toBe(1);
  });

  // The archives of our packages, and the jobs that fetch them.
  const KEPT = /^(?:\{deb,|(?:deb|rpm|appimage)-|mount-deb|mount-rpm)/;
  const ARTIFACT = (w: Record<string, unknown> | undefined): string => String(w?.name ?? w?.pattern ?? "");
  type Step = { uses?: string; run?: string; if?: string; with?: Record<string, unknown> };
  const jobs = ["ci.yml", "deb-mount.yml", "fedora-mount.yml"].flatMap((f) => {
    const w = Bun.YAML.parse(readFileSync(join(import.meta.dir, "../../.github/workflows", f), "utf8")) as { jobs: Record<string, { steps?: Step[] }> };
    return Object.entries(w.jobs).map(([job, j]) => ({ name: `${f} ${job}`, steps: j.steps ?? [] }));
  });

  test("each of those jobs checks them right after the download, fetches what is short once more, and ends if it stays short", () => {
    const fetching = jobs.flatMap(({ name, steps }) => {
      const i = steps.findIndex((s) => s.uses?.startsWith("actions/download-artifact@") && KEPT.test(ARTIFACT(s.with)));
      return i < 0 ? [] : [{ name, steps: steps.slice(i, i + 4) }];
    });
    expect(fetching.map((j) => j.name).sort()).toEqual(["ci.yml packages-installed", "ci.yml stock-ubuntu-26", "deb-mount.yml runner", "deb-mount.yml vm", "fedora-mount.yml fedora-atomic", "fedora-mount.yml fedora-vm"]);
    for (const { name, steps: [first, check, again, whole] } of fetching) {
      expect([name, check?.run?.includes("kept-files.sh check"), check?.if]).toEqual([name, true, undefined]);
      expect([name, again?.uses, again?.with?.path, again?.if]).toEqual([name, first?.uses, first?.with?.path, "steps.arrived.outputs.again != ''"]);
      expect([name, whole?.run]).toEqual([name, check?.run?.replace(" check ", " whole ")]);
    }
  });

  test("each of those archives is kept with its list", () => {
    const kept = jobs.flatMap(({ steps }) => steps.filter((s) => s.uses?.startsWith("actions/upload-artifact@") && KEPT.test(ARTIFACT(s.with)))
      .map((s) => ({ name: ARTIFACT(s.with), path: String(s.with?.path), listed: steps.some((x) => x.run?.includes(`kept-files.sh list ${ARTIFACT(s.with)} `)) })));
    expect(kept.map((k) => k.name).sort()).toEqual(["appimage-code-${{ matrix.arch }}", "appimage-moss-${{ matrix.arch }}", "deb-code-${{ matrix.arch }}", "deb-moss-${{ matrix.arch }}", "mount-deb", "mount-rpm", "rpm-code-${{ matrix.arch }}", "rpm-moss-${{ matrix.arch }}"]);
    for (const k of kept) expect([k.name, k.path.includes(`/${k.name}.sha256`), k.listed]).toEqual([k.name, true, true]);
  });
});
