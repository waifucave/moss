// The screen helpers' notices maker (scripts/release/screen-notices.ts), on a small fake of what `cargo fetch` unpacks: no crate is downloaded.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { authorsField, buildNotices, chosenLicence, IJG_LINE, licenceField, licenceFilesIn, pureOrIds, registryCrates, spdxText, TextGroups } from "./screen-notices";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const put = (file: string, text: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const pkg = (n: string, v: string) => `[[package]]\nname = "${n}"\nversion = "${v}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "x"\n`;

function world(withJpeg = true) {
  const root = mkdtempSync(join(tmpdir(), "moss-screen-notices-"));
  temps.push(root);
  const registry = join(root, "registry");
  const idx = join(registry, "index.crates.io-x");
  const lock = join(root, "Cargo.lock");
  writeFileSync(lock, [pkg("zeta", "2.0.0"), pkg("alpha", "1.0.0"), pkg("twin", "1.0.0"), pkg("nofile", "0.3.0"), ...(withJpeg ? [pkg("jpeg-encoder", "0.7.1")] : []), `[[package]]\nname = "moss-screen"\nversion = "0.0.0"\n`].join("\n"));
  put(join(idx, "alpha-1.0.0", "LICENSE-MIT"), "MIT\nCopyright (c) Alpha\r\n");
  put(join(idx, "alpha-1.0.0", "LICENSE-APACHE"), "Apache terms\n");
  put(join(idx, "alpha-1.0.0", "build-licence.rs"), "fn main() {}\n");
  put(join(idx, "zeta-2.0.0", "LICENSE-APACHE"), "Apache terms\n");
  put(join(idx, "twin-1.0.0", "LICENSE"), "Shared\n");
  put(join(idx, "nofile-0.3.0", "Cargo.toml"), `[package]\nname = "nofile"\nlicense = "MIT OR Apache-2.0"\nauthors = ["A. Person <a@example.org>", "B. Person"]\n`);
  put(join(idx, "jpeg-encoder-0.7.1", "LICENSE-IJG"), "IJG terms\n");
  return { lock, registry, root };
}

describe("the lock and the crates", () => {
  test("only registry crates are read, sorted", () => {
    const w = world();
    expect(registryCrates(readFileSync(w.lock, "utf8")).map((c) => `${c.name}@${c.version}`)).toEqual(["alpha@1.0.0", "jpeg-encoder@0.7.1", "nofile@0.3.0", "twin@1.0.0", "zeta@2.0.0"]);
  });

  test("a crate's licence files are the ones at its top, and a source file named like one is not", () => {
    const w = world();
    expect(licenceFilesIn(join(w.registry, "index.crates.io-x", "alpha-1.0.0"))).toEqual(["LICENSE-APACHE", "LICENSE-MIT"]);
  });

  test("the licence and the authors come from the crate's Cargo.toml", () => {
    const m = `[package]\nlicense = "MIT"\nauthors = ["A <a@x>", "B \\"b\\""]\n`;
    expect(licenceField(m)).toBe("MIT");
    expect(authorsField(m)).toEqual(["A <a@x>", 'B "b"']);
    expect(authorsField(`[package]\n`)).toEqual([]);
  });

  test("the standard text needs a licence the maker has and authors to name", () => {
    expect(spdxText("MIT OR Apache-2.0", ["A"])).toContain("Copyright (c) A");
    expect(spdxText("Apache-2.0", ["A"])).toContain("Apache License");
    expect(spdxText("GPL-3.0", ["A"])).toBeUndefined();
    expect(spdxText("MIT OR BSD-3-Clause", ["A"])).toBe(spdxText("MIT", ["A"]));
    expect(spdxText("(MIT OR Apache-2.0) AND Unicode-3.0", ["A"])).toBeUndefined();
    expect(spdxText("MIT AND Apache-2.0", ["A"])).toContain("Apache License");
    expect(spdxText("MIT", [])).toBeUndefined();
  });

  test("a pure OR takes the first licence the maker has a text for, and says which; one with none known still gives up", () => {
    expect(pureOrIds("MIT OR Apache-2.0 OR LGPL-2.1-or-later")).toEqual(["MIT", "Apache-2.0", "LGPL-2.1-or-later"]);
    expect(pureOrIds("(MIT OR BSD-3-Clause)")).toEqual(["MIT", "BSD-3-Clause"]);
    expect(chosenLicence("MIT OR BSD-3-Clause")).toBe("MIT");
    expect(chosenLicence("BSD-3-Clause OR Apache-2.0")).toBe("Apache-2.0");
    expect(spdxText("BSD-3-Clause OR Apache-2.0", ["A"])).toContain("Apache License");
    expect(spdxText("MIT OR Apache-2.0 OR LGPL-2.1-or-later", ["A"])).toBe(spdxText("MIT", ["A"]));
    expect(chosenLicence("GPL-3.0 OR LGPL-2.1-or-later")).toBeUndefined();
    expect(spdxText("GPL-3.0 OR LGPL-2.1-or-later", ["A"])).toBeUndefined();
    expect(chosenLicence("MIT")).toBeUndefined();
  });

  test("the notices entry of a crate whose pure OR was chosen from says which licence", () => {
    const root = mkdtempSync(join(tmpdir(), "moss-screen-notices-"));
    temps.push(root);
    const lock = join(root, "Cargo.lock");
    writeFileSync(lock, pkg("r-efi", "7.2.0"));
    put(join(root, "registry", "index.crates.io-x", "r-efi-7.2.0", "Cargo.toml"), `[package]\nname = "r-efi"\nlicense = "MIT OR Apache-2.0 OR LGPL-2.1-or-later"\nauthors = ["R. Author"]\n`);
    const { text, problems } = buildNotices({ lock, registry: join(root, "registry") });
    expect(problems).toEqual([]);
    expect(text).toContain("r-efi 7.2.0: MIT (chosen from MIT OR Apache-2.0 OR LGPL-2.1-or-later); authors: R. Author");
    expect(text).toContain("Crates: r-efi 7.2.0\n\nMIT License\n\nCopyright (c) R. Author");
  });

  test("a crate with no licence file and no authors, but an AUTHORS file at its top, gets that file's text as it is", () => {
    const root = mkdtempSync(join(tmpdir(), "moss-screen-notices-"));
    temps.push(root);
    const lock = join(root, "Cargo.lock");
    writeFileSync(lock, pkg("r-efi", "7.2.0"));
    const dir = join(root, "registry", "index.crates.io-x", "r-efi-7.2.0");
    put(join(dir, "Cargo.toml"), `[package]\nname = "r-efi"\nlicense = "MIT OR Apache-2.0 OR LGPL-2.1-or-later"\n`);
    put(join(dir, "AUTHORS"), "LICENSE:\n  triple-licensed\n\nCOPYRIGHT: (ordered alphabetically)\n  Copyright (C) 2017-2024 Red Hat, Inc.\n");
    const { text, problems } = buildNotices({ lock, registry: join(root, "registry") });
    expect(problems).toEqual([]);
    expect(text).toContain("r-efi 7.2.0: MIT (chosen from MIT OR Apache-2.0 OR LGPL-2.1-or-later); its licence and authors: the crate's AUTHORS file, below");
    expect(text).toContain("Crates: r-efi 7.2.0\n\nLICENSE:\n  triple-licensed\n\nCOPYRIGHT: (ordered alphabetically)\n  Copyright (C) 2017-2024 Red Hat, Inc.");
    expect(text).not.toContain("Copyright (c) the");
  });

  test("a crate with no licence file, no AUTHORS file and no authors is refused, with no holder made up", () => {
    const root = mkdtempSync(join(tmpdir(), "moss-screen-notices-"));
    temps.push(root);
    const lock = join(root, "Cargo.lock");
    writeFileSync(lock, pkg("bare", "1.0.0"));
    put(join(root, "registry", "index.crates.io-x", "bare-1.0.0", "Cargo.toml"), `[package]\nname = "bare"\nlicense = "MIT OR Apache-2.0"\n`);
    const { text, problems } = buildNotices({ lock, registry: join(root, "registry") });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("bare 1.0.0 ships no licence file");
    expect(text).not.toContain("Copyright (c)");
  });

  test("a mixed (A OR B) AND C is not a pure OR: every text is still required", () => {
    expect(pureOrIds("(MIT OR Apache-2.0) AND Unicode-3.0")).toBeUndefined();
    expect(pureOrIds("Apache-2.0 WITH LLVM-exception OR MIT")).toBeUndefined();
    expect(chosenLicence("(MIT OR Apache-2.0) AND Unicode-3.0")).toBeUndefined();
    expect(spdxText("(MIT OR Apache-2.0) AND Unicode-3.0", ["A"])).toBeUndefined();
    expect(spdxText("(MIT OR Apache-2.0) AND ISC", ["A"])).toContain("ISC License");
    expect(spdxText("(MIT OR Apache-2.0) AND ISC", ["A"])).toContain("Apache License");
  });

  test("equal texts are one group with every name that carries them", () => {
    const g = new TextGroups();
    g.add("b 1", "same"); g.add("a 1", "same"); g.add("c 1", "other");
    expect(g.groups()).toEqual([{ text: "same", names: ["a 1", "b 1"] }, { text: "other", names: ["c 1"] }]);
  });
});

describe("the notices file", () => {
  test("a crate with files, one without, equal texts merged, and the IJG line", () => {
    const w = world();
    const { text, problems } = buildNotices(w);
    expect(problems).toEqual([]);
    expect(text).toContain(IJG_LINE);
    expect(text).toContain("Crates: alpha 1.0.0, zeta 2.0.0\n\nApache terms");
    expect(text).toContain("Crates: alpha 1.0.0\n\nMIT\nCopyright (c) Alpha");
    expect(text.match(/Apache terms/g)?.length).toBe(1);
    expect(text).toContain("nofile 0.3.0: MIT (chosen from MIT OR Apache-2.0); authors: A. Person <a@example.org>, B. Person");
    expect(text).toContain("Copyright (c) A. Person <a@example.org>, B. Person");
    expect(text).not.toContain("fn main");
    expect(text).not.toContain(w.root);
  });

  test("a crate with no file and a licence the maker has no text of fails loudly, with no placeholder", () => {
    const w = world();
    put(join(w.registry, "index.crates.io-x", "odd-1.0.0", "Cargo.toml"), `[package]\nname = "odd"\nlicense = "BSD-3-Clause"\nauthors = ["X"]\n`);
    writeFileSync(w.lock, readFileSync(w.lock, "utf8") + "\n" + pkg("odd", "1.0.0"));
    const { text, problems } = buildNotices(w);
    expect(problems.join("\n")).toContain("odd 1.0.0 ships no licence file");
    expect(text).not.toContain("odd 1.0.0: ");
  });

  test("the same bytes on every run", () => {
    const w = world();
    expect(buildNotices(w).text).toBe(buildNotices(w).text);
  });

  test("no IJG line without jpeg-encoder, and a crate that was not unpacked is a problem", () => {
    const w = world(false);
    expect(buildNotices(w).text).not.toContain(IJG_LINE);
    writeFileSync(w.lock, readFileSync(w.lock, "utf8") + "\n" + pkg("ghost", "9.9.9"));
    expect(buildNotices(w).problems.join("\n")).toContain("ghost 9.9.9");
  });
});
