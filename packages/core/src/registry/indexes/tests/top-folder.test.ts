// MOSS's tar reader and an archive made the usual way (`tar czf x.tgz -C dist .`): its `./` entry is the archive's own top
// folder, skipped, and `./`-prefixed names are taken as plain paths, for a plugin archive and a download alike.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unpackTarGz } from "../unpack";
import { tgz } from "./tar-fixture";

const fresh = () => join(mkdtempSync(join(tmpdir(), "moss-top-folder-")), "out");

test("a ./ entry is skipped and ./-prefixed paths are taken, with a plugin's marker and with none", () => {
  const plugin = tgz([{ path: "./", type: "5" }, { path: "./moss.json", data: "{}" }, { path: "././client/", type: "5" }, { path: "./client/index.js", data: "x" }]);
  const dest = fresh();
  expect(unpackTarGz(plugin, dest)).toBe(dest);
  expect(readFileSync(join(dest, "client", "index.js"), "utf8")).toBe("x");
  const plain = fresh();
  unpackTarGz(tgz([{ path: "./", type: "5" }, { path: "./a.js", data: "1" }]), plain, { root: "none" });
  console.log(`evidence: a ./ tar unpacked: moss.json ${existsSync(join(dest, "moss.json"))}, a.js ${existsSync(join(plain, "a.js"))}`);
  expect(existsSync(join(plain, "a.js"))).toBe(true);
});

test("a ./ file, or a path that still leaves the folder after ./, is refused", () => {
  expect(() => unpackTarGz(tgz([{ path: "./", data: "x" }]), fresh(), { root: "none" })).toThrow("the path");
  expect(() => unpackTarGz(tgz([{ path: "./../x.js", data: "x" }]), fresh(), { root: "none" })).toThrow("the path");
});
