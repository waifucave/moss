// scripts/ci/apt-ubuntu-sources.sh: from sample apt sources (a fixture folder, never /etc) only the Ubuntu archive ones are kept.
// scripts/ci/apt-retry.sh: refuses off a hosted runner. And no workflow step on a hosted Ubuntu runner runs `apt-get update` around the helper.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const filter = join(import.meta.dir, "apt-ubuntu-sources.sh");
const tmp = mkdtempSync(join(tmpdir(), "apt-ubuntu-sources-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function fixture(name: string, files: Record<string, string>): string {
  const etc = join(tmp, name, "etc");
  mkdirSync(join(etc, "sources.list.d"), { recursive: true });
  for (const [f, text] of Object.entries(files)) writeFileSync(join(etc, f), text);
  return etc;
}
function run(etc: string): { out: string; kept: Record<string, string> } {
  const dest = join(etc, "..", "out");
  const r = Bun.spawnSync(["bash", filter, etc, dest], { stdout: "pipe", stderr: "pipe" });
  expect(r.exitCode).toBe(0);
  const kept: Record<string, string> = { "sources.list": readFileSync(join(dest, "sources.list"), "utf8") };
  for (const f of readdirSync(join(dest, "sources.list.d"))) kept[f] = readFileSync(join(dest, "sources.list.d", f), "utf8");
  return { out: r.stdout.toString().trim(), kept };
}

const UBUNTU_2404 = `Types: deb
URIs: http://azure.archive.ubuntu.com/ubuntu/
Suites: noble noble-updates noble-backports
Components: main restricted universe multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg

## Ubuntu security updates.
Types: deb
URIs: http://security.ubuntu.com/ubuntu/
Suites: noble-security
Components: main restricted universe multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
`;
const MICROSOFT_LIST = "deb [arch=amd64,arm64,armhf signed-by=/usr/share/keyrings/microsoft-prod.gpg] https://packages.microsoft.com/ubuntu/24.04/prod noble main\n";
const DOCKER_SOURCES = "Types: deb\nURIs: https://download.docker.com/linux/ubuntu\nSuites: noble\nComponents: stable\nSigned-By: /etc/apt/keyrings/docker.asc\n";

describe("only the Ubuntu archive sources are kept", () => {
  test("ubuntu-24.04: ubuntu.sources stays, Microsoft's and Docker's go", () => {
    const etc = fixture("u2404", { "sources.list": "# see ubuntu.sources\n", "sources.list.d/ubuntu.sources": UBUNTU_2404, "sources.list.d/microsoft-prod.list": MICROSOFT_LIST, "sources.list.d/docker.sources": DOCKER_SOURCES });
    const { out, kept } = run(etc);
    expect(Object.keys(kept).sort()).toEqual(["sources.list", "ubuntu.sources"]);
    expect(kept["ubuntu.sources"] ?? "").toContain("azure.archive.ubuntu.com");
    expect(kept["ubuntu.sources"] ?? "").toContain("security.ubuntu.com");
    expect(out).toContain("kept 2,");
    expect(out).toContain("microsoft-prod.list");
    expect(out).toContain("docker.sources");
    expect(readFileSync(join(etc, "sources.list.d", "microsoft-prod.list"), "utf8")).toBe(MICROSOFT_LIST); // the source folder is not changed
  });

  test("ubuntu-22.04: sources.list lines (mirror list, regional mirror) stay, a PPA line mixed in goes", () => {
    const list = [
      "deb mirror+file:/etc/apt/apt-mirrors.txt jammy main restricted",
      "deb [arch=amd64] http://us.archive.ubuntu.com/ubuntu/ jammy-updates main",
      "deb https://ppa.launchpadcontent.net/git-core/ppa/ubuntu jammy main",
      "deb-src https://archive.ubuntu.com/ubuntu jammy main",
      "# deb http://example.invalid/ubuntu jammy main",
    ].join("\n") + "\n";
    const { kept } = run(fixture("u2204", { "sources.list": list, "sources.list.d/microsoft-prod.list": MICROSOFT_LIST }));
    expect(kept["sources.list"]!.trim().split("\n")).toEqual(list.split("\n").slice(0, 2).concat(list.split("\n")[3]!));
    expect(Object.keys(kept)).toEqual(["sources.list"]);
  });

  test("indented entries are kept and counted", () => {
    const { kept, out } = run(fixture("indent", { "sources.list": "  deb http://security.ubuntu.com/ubuntu noble-security main\n\tdeb http://archive.ubuntu.com/ubuntu noble main\n" }));
    expect(kept["sources.list"]!.trim().split("\n").length).toBe(2);
    expect(out).toContain("kept 2,");
  });

  test("ubuntu-24.04-arm: ports.ubuntu.com stays", () => {
    const { kept, out } = run(fixture("arm", { "sources.list.d/ubuntu.sources": UBUNTU_2404.replaceAll("azure.archive.ubuntu.com", "ports.ubuntu.com") }));
    expect(kept["ubuntu.sources"] ?? "").toContain("ports.ubuntu.com");
    expect(out).toContain("kept 2,");
  });

  test("a stanza listing an Ubuntu and a foreign URI is not kept; look-alike hosts are not Ubuntu", () => {
    const mixed = "Types: deb\nURIs: http://archive.ubuntu.com/ubuntu/ https://packages.microsoft.com/ubuntu/24.04/prod\nSuites: noble\nComponents: main\n";
    const lookalike = "deb http://archive.ubuntu.com.evil.example/ubuntu noble main\ndeb http://notarchive.ubuntu.com.example/ubuntu noble main\ndeb http://evilarchive.ubuntu.com/ubuntu noble main\n";
    const { kept, out } = run(fixture("odd", { "sources.list.d/mixed.sources": mixed, "sources.list.d/look.list": lookalike }));
    expect(Object.keys(kept)).toEqual(["sources.list"]);
    expect(out).toContain("kept 0,");
  });
});

describe("two kept stanzas stay two stanzas", () => {
  test("two Ubuntu stanzas and a foreign one give two blank-line separated stanzas", () => {
    const foreign = "Types: deb\nURIs: https://download.docker.com/linux/ubuntu\nSuites: noble\nComponents: stable\n";
    const { kept } = run(fixture("two", { "sources.list.d/all.sources": `${UBUNTU_2404}\n${foreign}` }));
    const stanzas = kept["all.sources"]!.trim().split(/\n\s*\n/);
    expect(stanzas.length).toBe(2);
    for (const st of stanzas) expect(st.split("\n").filter((l) => l.startsWith("URIs:")).length).toBe(1);
  });
});

describe("the Ubuntu index check after an update", () => {
  // The function is read out of apt-retry.sh and run against a fixture lists folder.
  const text = readFileSync(join(import.meta.dir, "apt-retry.sh"), "utf8");
  const fn = text.slice(text.indexOf("ubuntu_index_in()"), text.indexOf("ubuntu_lists_ok()"));
  function check(names: Record<string, string>): boolean {
    const dir = mkdtempSync(join(tmp, "lists-"));
    for (const [n, body] of Object.entries(names)) writeFileSync(join(dir, n), body);
    return Bun.spawnSync(["bash", "-c", `${fn}\nubuntu_index_in "$1"`, "x", dir]).exitCode === 0;
  }
  test("x64 mirror-list names, azure, ports and security names count", () => {
    expect(check({ "_etc_apt_apt-mirrors.txt_dists_noble_InRelease": "x" })).toBe(true);
    expect(check({ "_etc_apt_apt-mirrors.txt_dists_noble-updates_InRelease": "x" })).toBe(true);
    expect(check({ "azure.archive.ubuntu.com_ubuntu_dists_noble_InRelease": "x" })).toBe(true);
    expect(check({ "ports.ubuntu.com_ubuntu-ports_dists_noble_InRelease": "x" })).toBe(true);
  });
  test("an empty file, or only a third-party index, does not count", () => {
    expect(check({ "_etc_apt_apt-mirrors.txt_dists_noble_InRelease": "" })).toBe(false);
    expect(check({ "packages.microsoft.com_ubuntu_24.04_prod_dists_noble_Release.gpg": "x" })).toBe(false);
    expect(check({})).toBe(false);
  });
});

describe("the update helper", () => {
  test("refuses off a GitHub-hosted runner, before any sudo", () => {
    const r = Bun.spawnSync(["bash", join(import.meta.dir, "apt-retry.sh"), "update", "-qq"], { env: { PATH: process.env.PATH ?? "" }, stdout: "pipe", stderr: "pipe" });
    expect(r.exitCode).toBe(2);
    expect(r.stdout.toString()).toContain("refused");
  });
});

describe("a machine with no Ubuntu source", () => {
  // `set_aside` read out of apt-retry.sh and run against a fixture folder in place of /etc.
  const text = readFileSync(join(import.meta.dir, "apt-retry.sh"), "utf8");
  const body = text.slice(text.indexOf("entries() {"), text.indexOf("# After an update on Ubuntu"));
  function setAside(name: string, files: Record<string, string>) {
    const etc = fixture(name, files);
    writeFileSync(join(etc, "os-release"), "ID=ubuntu\n");
    const fn = body.replaceAll("/etc/os-release", join(etc, "os-release")).replaceAll("/etc/apt", etc).replaceAll("/var/tmp/apt-sources-set-aside", join(etc, "..", "aside"));
    const r = Bun.spawnSync(["bash", "-c", `set -u\nhere="${import.meta.dir}"\nSUDO=(env)\nin_container() { return 1; }\n${fn}\nset_aside\necho went on`], { stdout: "pipe", stderr: "pipe" });
    return { code: r.exitCode, out: r.stdout.toString().trim().split("\n") };
  }
  test("ends the step at once, with one line that says so", () => {
    const r = setAside("broken", { "sources.list": "", "sources.list.d/microsoft-prod.list": MICROSOFT_LIST });
    expect(r.code).toBe(1);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatch(/^::error::apt-retry: this machine came up with no Ubuntu package source .*microsoft-prod\.list/);
  });
  test("a machine that has them goes on", () => {
    const r = setAside("whole", { "sources.list": "", "sources.list.d/ubuntu.sources": UBUNTU_2404, "sources.list.d/microsoft-prod.list": MICROSOFT_LIST });
    expect(r.code).toBe(0);
    expect(r.out.at(-1)).toBe("went on");
  });
});

/** An apt update on a line, options before the verb included (`-qq`, `-o Acquire::Retries=3`). */
const APT_UPDATE = /\bapt(-get)?\s+(-o\s+\S+\s+|-\S+\s+)*update\b/;

describe("workflows: an apt update on a hosted Ubuntu runner goes through the helper", () => {
  // The steps that run an apt update on their own on purpose: inside a container, or in a VM the job boots, or pinned by another test.
  const OWN_UPDATE = [
    { file: "ci.yml", has: "apt-get -o Acquire::Retries=3 install -y -qq --no-install-recommends gpgv sqv apt-utils ca-certificates unzip && break" }, // the container legs
    { file: "ci.yml", has: "docker run --rm debian:12" }, // inside a Debian container
    { file: "parity.yml", has: "apt-get -o Acquire::Retries=3 install -y -qq --no-install-recommends ca-certificates unzip git && break" }, // the no-systemd leg's Debian container
    { file: "deb-mount.yml", has: "ci@127.0.0.1" }, // inside the cloud image's VM
    { file: "cowork-guest-image-build.yml", has: "sudo apt-get update -qq" }, // its two host-tool lines are pinned by guest-image-build-gates.test.ts
  ];
  test("an option with a value before the verb (`apt-get -o Acquire::Retries=3 update`) is still an update", () => {
    const update = APT_UPDATE;
    expect(update.test("apt-get -o Acquire::Retries=3 update -qq")).toBe(true);
    expect(update.test("sudo apt-get -qq update")).toBe(true);
    expect(update.test("apt-get install -y update-notifier")).toBe(false);
  });
  test("no step calls apt-get update or apt update except the listed ones", () => {
    const dir = join(root, ".github", "workflows");
    const found: string[] = [];
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".yml"))) {
      for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
        if (/^\s*(#|- name:)/.test(line) || !APT_UPDATE.test(line) || line.includes("apt-retry.sh")) continue;
        if (OWN_UPDATE.some((o) => o.file === f && line.includes(o.has))) continue;
        found.push(`${f}: ${line.trim()}`);
      }
    }
    expect(found).toEqual([]);
  });

  // Under `bash -e` a failure on the left of `&&` ends the step only when that line is the step's last: with a line after it, the job went
  // on without its packages (run 50957836140). So the update has a line of its own wherever anything follows.
  test("a step never joins the update to another command with && and then goes on", () => {
    const dir = join(root, ".github", "workflows");
    const found: string[] = [];
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".yml"))) {
      const lines = readFileSync(join(dir, f), "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!/^\s+\S*bash \S*apt-retry\.sh"? .*&&/.test(line)) return;
        const indent = /^\s*/.exec(line)![0].length;
        const next = lines.slice(i + 1).find((l) => l.trim() !== "");
        if (next !== undefined && /^\s*/.exec(next)![0].length >= indent) found.push(`${f}:${i + 1}`);
      });
    }
    expect(found).toEqual([]);
  });

  // A container's own update and install (no checkout yet, so no helper) take the helper's way inline: tried three times, and a tool still
  // missing fails by name. Once a failed update skipped the install, and the next line's `sqv --version` failed as exit 127.
  test("a container step's own apt install is tried three times and names a tool still missing", () => {
    for (const { file, has } of OWN_UPDATE.filter((o) => o.has.endsWith("&& break"))) {
      const text = readFileSync(join(root, ".github", "workflows", file), "utf8");
      const at = text.indexOf(has);
      expect(at).toBeGreaterThan(0);
      const step = text.slice(text.lastIndexOf("- name:", at), text.indexOf("\n\n", at));
      expect(step).toContain("for try in 1 2 3; do");
      expect(step).toContain("is not installed after the apt install");
    }
  });

  // A script a job runs can update apt itself: Playwright's `install --with-deps` does, as root. The files that call it are listed here
  // (a new one shows up as a difference), and the job that runs them sets the sources aside with the helper before it.
  test("Playwright's --with-deps runs only in the galleries, and the gallery job sets the sources aside before them", () => {
    const withDeps = Bun.spawnSync(["git", "grep", "-l", "-e", "--with-deps", "--", ":!*.md", ":!*.test.ts"], { cwd: root, stdout: "pipe" }).stdout.toString().trim().split("\n").filter(Boolean).sort();
    expect(withDeps).toEqual(["plugins/moss/plugins/base-theme/gallery/ci.ts", "plugins/moss/plugins/canvas/gallery/ci.ts", "plugins/moss/plugins/shell/gallery/ci.ts",
      // Another repository's workflow, kept here (scripts/craft/export-release-repo.ts): no job of this one runs it.
      "vendor/craft/release/release.yml"]);
    const ci = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
    const job = ci.slice(ci.indexOf("\n  gallery:\n"), ci.indexOf("\n  gallery:\n") + 4000);
    const aside = job.indexOf("run: bash scripts/ci/apt-retry.sh update -qq");
    const render = job.indexOf("run: bun scripts/workspaces.ts run gallery");
    expect(aside).toBeGreaterThan(0);
    expect(render).toBeGreaterThan(aside);
  });
});
