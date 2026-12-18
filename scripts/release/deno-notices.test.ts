// The deno notices file's maker (scripts/release/deno-notices.ts), on a small fake of what CI unpacks: no crate is downloaded.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { apslFolders, authorsField, buildNotices, licenceField, licenceIds, licenceFilesIn, licenceFilesUnder, MPL_CRATES, registryCrates, TextGroups, V8_LINKED } from "./deno-notices";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const put = (file: string, text: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };

const LOCK = [
  ...["cooked-waker", "cssparser", "cssparser-macros", "dtoa-short", "smartstring"].map((n) => `[[package]]\nname = "${n}"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "x"\n`),
  `[[package]]\nname = "serde"\nversion = "1.2.3"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "x"\n`,
  `[[package]]\nname = "nolicence"\nversion = "0.1.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "x"\n`,
  `[[package]]\nname = "deno"\nversion = "2.9.9"\n`,
].join("\n");

function world() {
  const root = mkdtempSync(join(tmpdir(), "moss-deno-notices-"));
  temps.push(root);
  const [deno, reg, v8] = [join(root, "deno"), join(root, "registry", "index.crates.io-x"), join(root, "v8")];
  put(join(deno, "Cargo.lock"), LOCK);
  put(join(deno, "LICENSE.md"), "MIT License\n\nCopyright 2018-2026 the Deno authors\n");
  for (const m of MPL_CRATES) put(join(reg, `${m}-1.0.0`, "LICENSE"), "Mozilla Public License Version 2.0\n");
  put(join(reg, "serde-1.2.3", "LICENSE-MIT"), "MIT\nCopyright (c) Serde\n");
  put(join(reg, "serde-1.2.3", "LICENSE-APACHE"), "Apache License 2.0\n");
  put(join(reg, "nolicence-0.1.0", "Cargo.toml"), `[package]\nname = "nolicence"\nlicense = "MIT OR Apache-2.0 OR LGPL-2.1-or-later"\nauthors = ["A. Person <a@example.org>", "B. Other"]\n`);
  const spdx = join(root, "spdx");
  for (const id of ["MIT", "Apache-2.0", "LGPL-2.1-or-later"]) put(join(spdx, "text", `${id}.txt`), `standard text of ${id}\n`);
  put(join(v8, "third_party", "partition_alloc", "src", "partition_alloc", "third_party", "apple_apsl", "LICENSE"), "APPLE PUBLIC SOURCE LICENSE Version 2.0\n");
  put(join(v8, "third_party", "partition_alloc", "src", "partition_alloc", "third_party", "apple_apsl", "malloc.h"), "// apple\n");
  for (const f of V8_LINKED) put(join(v8, ...f.split("/"), "LICENSE"), f === "v8" ? "V8 BSD\n" : `licence of ${f}\n`);
  put(join(v8, "v8", "test", "LICENSE"), "a test's licence, never printed\n");
  put(join(v8, "v8", "copying-phase.cc"), "// a source file named like a licence file\n");
  const revisions = { rustyV8Tag: "v158.0.0", rustyV8Commit: "r".repeat(40), v8Commit: "v".repeat(40), partitionAllocCommit: "p".repeat(40), partitionAllocUrl: "https://example.org/pa.git" };
  return { deno, registry: join(root, "registry"), v8, spdx, revisions, root };
}

describe("reading Cargo.lock and the unpacked crates", () => {
  test("only registry crates are read, and a crate's licence files are the ones at its top", () => {
    expect(registryCrates(LOCK).map((c) => c.name)).toEqual([...MPL_CRATES, "serde", "nolicence"]);
    const w = world();
    expect(licenceFilesIn(join(w.registry, "index.crates.io-x", "serde-1.2.3"))).toEqual(["LICENSE-APACHE", "LICENSE-MIT"]);
    expect(licenceField(`[package]\nlicense = "MIT"\n`)).toBe("MIT");
    expect(licenceFilesUnder(join(w.v8, "v8"))).toEqual(["LICENSE"]);
  });

  test("a symlink is never entered or read", () => {
    const w = world();
    symlinkSync(join(w.root, "deno", "LICENSE.md"), join(w.v8, "v8", "LICENSE-LINK"));
    expect(licenceFilesUnder(join(w.v8, "v8"))).toEqual(["LICENSE"]);
  });

  test("equal texts are one group with every name that carries them", () => {
    const g = new TextGroups();
    g.add("b@1", "same"); g.add("a@1", "same"); g.add("c@1", "other");
    expect(g.groups()).toEqual([{ text: "same", names: ["a@1", "b@1"] }, { text: "other", names: ["c@1"] }]);
  });
});

describe("licence fields", () => {
  test("identifiers of an SPDX-style field, and a crate's authors", () => {
    expect(licenceIds("MIT/Apache-2.0")).toEqual(["Apache-2.0", "MIT"]);
    expect(licenceIds("(MIT OR Apache-2.0 WITH LLVM-exception) AND Zlib")).toEqual(["Apache-2.0", "LLVM-exception", "MIT", "Zlib"]);
    expect(authorsField(`[package]\nauthors = [\n  "A <a@x>",\n  "B \\"b\\"",\n]\nname = "x"\n`)).toEqual(["A <a@x>", 'B "b"']);
    expect(authorsField(`[package]\nname = "x"\n`)).toEqual([]);
  });
  test("apple_apsl folders are found at any depth", () => {
    const w = world();
    expect(apslFolders(join(w.v8, "third_party", "partition_alloc"))).toEqual(["src/partition_alloc/third_party/apple_apsl"]);
  });
});

describe("the notices file", () => {
  test("holds Deno's licence, the MPL crates with their source, V8's files, each crate text once, and the crates with no file", () => {
    const w = world();
    const { text, problems } = buildNotices(w);
    expect(problems).toEqual([]);
    expect(text).toContain("Copyright 2018-2026 the Deno authors");
    for (const m of MPL_CRATES) expect(text).toContain(`- ${m} 1.0.0: https://crates.io/crates/${m}/1.0.0`);
    expect(text.split("Mozilla Public License Version 2.0").length - 1).toBe(1);
    expect(text).toContain("Crates: cooked-waker@1.0.0, cssparser-macros@1.0.0, cssparser@1.0.0, dtoa-short@1.0.0, smartstring@1.0.0");
    expect(text).toContain("Crates: serde@1.2.3\n\nMIT\nCopyright (c) Serde");
    expect(text).toContain("Files: v8/LICENSE\n\nV8 BSD");
    expect(text).toContain("  - nolicence@0.1.0: MIT OR Apache-2.0 OR LGPL-2.1-or-later; authors: A. Person <a@example.org>, B. Other");
    for (const id of ["MIT", "Apache-2.0", "LGPL-2.1-or-later"]) expect(text).toContain(`Licence: ${id}\n\nstandard text of ${id}`);
    expect(text).not.toContain("a test's licence");
  });

  test("the Apple Public Source License files are named, with where their unmodified source is", () => {
    const { text, problems } = buildNotices(world());
    expect(problems).toEqual([]);
    const apsl = "third_party/partition_alloc/src/partition_alloc/third_party/apple_apsl";
    expect(text).toContain(`  - ${apsl}/LICENSE\n  - ${apsl}/malloc.h`);
    expect(text).toContain(`tag v158.0.0 (commit ${"r".repeat(40)}), which pins V8 at commit ${"v".repeat(40)}`);
    expect(text).toContain(`partition_alloc at commit ${"p".repeat(40)} (https://example.org/pa.git)`);
    expect(text).toContain("assumed to be linked");
    expect(text).toContain(`Files: ${apsl}/LICENSE\n\nAPPLE PUBLIC SOURCE LICENSE Version 2.0`);
  });

  test("the same inputs give the same bytes", () => {
    const w = world();
    expect(buildNotices(w).text).toBe(buildNotices(w).text);
  });

  test("a licence the no-file crates name that the SPDX data lacks, and no apple_apsl folder, are problems", () => {
    const w = world();
    rmSync(join(w.spdx, "text", "MIT.txt"));
    rmSync(join(w.v8, "third_party", "partition_alloc", "src"), { recursive: true });
    expect(buildNotices(w).problems).toEqual([
      "no apple_apsl folder in V8's partition_alloc: the Apple Public Source License paragraph names it",
      "the SPDX list has no text for MIT, which crates with no licence file name",
    ]);
  });

  test("an unpacked crate that is missing, an MPL crate gone from the lock and a V8 folder gone are each a problem", () => {
    const w = world();
    rmSync(join(w.registry, "index.crates.io-x", "serde-1.2.3"), { recursive: true });
    rmSync(join(w.v8, "third_party", "icu"), { recursive: true });
    put(join(w.deno, "Cargo.lock"), LOCK.replace('name = "smartstring"', 'name = "other"'));
    const { problems } = buildNotices(w);
    expect(problems).toEqual([
      "2 crate(s) of Cargo.lock were not unpacked in the registry: other@1.0.0, serde@1.2.3",
      "smartstring is not in Cargo.lock any more: the MPL-2.0 paragraph names it",
      "V8's third_party/icu is not in the checkout",
    ]);
  });
});
