// `--promote`'s Linux half: the suites a run writes, the stable suite made from a version's own beta tree, and what `publish.ts --promote`
// prints and says. Fixture trees only; nothing is signed, uploaded or downloaded.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseFields, suitesServed, promoteSuite, releaseDateProblems } from "./linux-repo";
import { promoteNextSteps, promotedNotes } from "./publish";

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "moss-promote-linux-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const AT = new Date(Date.UTC(2026, 11, 11, 12));
const stanza = (name: string, v: string, arch: string) => `Package: ${name}\nVersion: ${v}\nArchitecture: ${arch}\nFilename: pool/main/c/moss/${name}_${v}_${arch}.deb\n`;

/** A beta tree as `metadata` makes it, with packages at `versions`. */
function betaTree(versions: { deb: string; rpm: string } = { deb: "1.2.3", rpm: "1.2.3" }): string {
  const t = tmp();
  const dists = join(t, "apt", "dists", "beta");
  for (const arch of ["amd64", "arm64"]) {
    mkdirSync(join(dists, "main", `binary-${arch}`), { recursive: true });
    const packages = `${stanza("moss", versions.deb, arch)}\n${stanza("moss-code", versions.deb, arch)}\n`;
    writeFileSync(join(dists, "main", `binary-${arch}`, "Packages"), packages);
    writeFileSync(join(dists, "main", `binary-${arch}`, "Packages.gz"), Bun.gzipSync(new TextEncoder().encode(packages)));
  }
  mkdirSync(join(t, "apt", "pool", "main", "c", "moss"), { recursive: true });
  writeFileSync(join(t, "apt", "pool", "main", "c", "moss", `moss_${versions.deb}_amd64.deb`), "deb");
  writeFileSync(join(dists, "Release"), "Origin: MOSS\nLabel: MOSS\nSuite: beta\nCodename: beta\nDate: Fri, 06 Nov 2026 00:00:00 UTC\nValid-Until: Sun, 06 Dec 2026 00:00:00 UTC\nArchitectures: amd64 arm64\nComponents: main\nSHA256:\n abc 10 main/binary-amd64/Packages\n");
  const rpm = join(t, "rpm", "beta", "x86_64");
  mkdirSync(join(rpm, "packages"), { recursive: true });
  mkdirSync(join(rpm, "repodata"), { recursive: true });
  writeFileSync(join(rpm, "packages", `moss-${versions.rpm}-1.x86_64.rpm`), "rpm");
  writeFileSync(join(rpm, "repodata", "repomd.xml"), "<repomd/>");
  writeFileSync(join(rpm, "repodata", "primary.xml.gz"), Bun.gzipSync(new TextEncoder().encode(`<metadata><package><location href="packages/moss-${versions.rpm}-1.x86_64.rpm"/></package></metadata>`)));
  return t;
}

describe("the suites a run writes", () => {
  test("a full release fills stable and beta; a beta release fills beta alone", () => {
    expect(suitesServed("latest")).toEqual(["stable", "beta"]);
    expect(suitesServed("beta")).toEqual(["beta"]);
  });
});

describe("promoting a beta's repository tree to the stable suite", () => {
  test("Packages and repodata are copied, Suite and Codename rewritten, the dates fresh", () => {
    const beta = betaTree();
    const out = tmp();
    expect(promoteSuite(beta, out, "1.2.3", AT)).toEqual({ debs: 4, rpms: 1 });
    for (const arch of ["amd64", "arm64"]) {
      for (const f of ["Packages", "Packages.gz"]) {
        expect(readFileSync(join(out, "apt", "dists", "stable", "main", `binary-${arch}`, f))).toEqual(readFileSync(join(beta, "apt", "dists", "beta", "main", `binary-${arch}`, f)));
      }
    }
    const release = readFileSync(join(out, "apt", "dists", "stable", "Release"), "utf8");
    const fields = releaseFields(release);
    expect(fields.get("suite")).toEqual(["stable"]);
    expect(fields.get("codename")).toEqual(["stable"]);
    expect(release).toContain("SHA256:\n abc 10 main/binary-amd64/Packages");
    expect(releaseDateProblems(release, AT)).toEqual([]);
    expect(existsSync(join(out, "apt", "pool", "main", "c", "moss", "moss_1.2.3_amd64.deb"))).toBe(true);
    // The beta tree itself is as it was.
    expect(releaseFields(readFileSync(join(beta, "apt", "dists", "beta", "Release"), "utf8")).get("suite")).toEqual(["beta"]);
    expect(existsSync(join(out, "apt", "dists", "beta"))).toBe(false);
    expect(readFileSync(join(out, "rpm", "stable", "x86_64", "repodata", "repomd.xml"), "utf8")).toBe("<repomd/>");
    expect(readFileSync(join(out, "rpm", "stable", "x86_64", "packages", "moss-1.2.3-1.x86_64.rpm"), "utf8")).toBe("rpm");
  });

  test("a package of another version refuses the promotion and writes nothing", () => {
    const out = tmp();
    expect(() => promoteSuite(betaTree({ deb: "1.2.2", rpm: "1.2.3" }), out, "1.2.3", AT)).toThrow(/is 1\.2\.2, not 1\.2\.3/);
    expect(() => promoteSuite(betaTree({ deb: "1.2.3", rpm: "1.2.2" }), out, "1.2.3", AT)).toThrow(/moss-1\.2\.2-1\.x86_64\.rpm is not 1\.2\.3/);
    expect(existsSync(join(out, "apt"))).toBe(false);
    expect(existsSync(join(out, "rpm"))).toBe(false);
    expect(() => promoteSuite(tmp(), out, "1.2.3", AT)).toThrow(/not a beta repository tree/);
  });

  test("a deb version with a Debian revision is the version", () => {
    const out = tmp();
    expect(promoteSuite(betaTree({ deb: "1.2.3-1", rpm: "1.2.3" }), out, "1.2.3", AT)).toEqual({ debs: 4, rpms: 1 });
    expect(() => promoteSuite(betaTree({ deb: "1.2.30-1", rpm: "1.2.3" }), tmp(), "1.2.3", AT)).toThrow(/not 1\.2\.3/);
  });

  test("a Release without Suite refuses and writes nothing", () => {
    const beta = betaTree();
    const rel = join(beta, "apt", "dists", "beta", "Release");
    writeFileSync(rel, readFileSync(rel, "utf8").replace(/^Suite:.*\n/m, ""));
    const out = tmp();
    expect(() => promoteSuite(beta, out, "1.2.3", AT)).toThrow(/no Suite and Codename/);
    expect(existsSync(join(out, "apt"))).toBe(false);
    expect(existsSync(join(out, "rpm"))).toBe(false);
  });

  test("the rpm repodata's package locations are relative to the repository", () => {
    const beta = betaTree();
    const out = tmp();
    promoteSuite(beta, out, "1.2.3", AT);
    const xml = new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(readFileSync(join(out, "rpm", "stable", "x86_64", "repodata", "primary.xml.gz")))));
    const hrefs = [...xml.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!);
    expect(hrefs).toEqual(["packages/moss-1.2.3-1.x86_64.rpm"]);
    for (const h of hrefs) expect(existsSync(join(out, "rpm", "stable", "x86_64", h))).toBe(true);
    // An absolute location is refused.
    writeFileSync(join(beta, "rpm", "beta", "x86_64", "repodata", "primary.xml.gz"), Bun.gzipSync(new TextEncoder().encode('<location href="/rpm/beta/x86_64/packages/moss-1.2.3-1.x86_64.rpm"/>')));
    expect(() => promoteSuite(beta, tmp(), "1.2.3", AT)).toThrow(/not a path inside the repository/);
  });
});

describe("what publish.ts --promote tells the owner", () => {
  test("the next steps name promote, sign and upload; the full release's notes carry no (beta)", () => {
    const steps = promoteNextSteps("1.2.3").join("\n");
    expect(steps).toContain("linux-repo.ts promote --from");
    expect(steps).toContain("--version 1.2.3");
    expect(steps).toContain("linux-repo.ts sign --dir");
    expect(steps).toContain("linux-repo.ts upload --dir");
    expect(promotedNotes("1.2.3").startsWith("MOSS 1.2.3.\n")).toBe(true);
    expect(promotedNotes("1.2.3")).not.toContain("beta");
    expect(promotedNotes("1.2.3")).toContain("## Source of bundled programs");
  });
});
