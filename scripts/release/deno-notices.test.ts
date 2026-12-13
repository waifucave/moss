// The deno notices file's maker (scripts/release/deno-notices.ts), on a small fake of what CI unpacks: no crate is downloaded.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildNotices, licenceField, licenceFilesIn, licenceFilesUnder, MPL_CRATES, registryCrates, TextGroups, V8_LINKED } from "./deno-notices";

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
  put(join(reg, "nolicence-0.1.0", "Cargo.toml"), `[package]\nname = "nolicence"\nlicense = "MIT OR Apache-2.0"\n`);
  for (const f of V8_LINKED) put(join(v8, ...f.split("/"), "LICENSE"), f === "v8" ? "V8 BSD\n" : `licence of ${f}\n`);
  put(join(v8, "v8", "test", "LICENSE"), "a test's licence, never printed\n");
  put(join(v8, "v8", "copying-phase.cc"), "// a source file named like a licence file\n");
  return { deno, registry: join(root, "registry"), v8, root };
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
    expect(text).toContain("  - nolicence@0.1.0: MIT OR Apache-2.0");
    expect(text).not.toContain("a test's licence");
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
