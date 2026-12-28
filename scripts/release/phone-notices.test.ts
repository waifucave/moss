// The phone apps' licences (phone-notices.ts): what is read from cargo, Package.resolved, Gradle and the POMs, and that the committed lists hold
// every Swift package and crate the lock files name for them.
import { expect, test } from "bun:test";
import { linkedCrates, listed, moduleLicence, modules, pomSays, swiftPackages, without } from "./phone-notices";

test("the crates that are linked, each once, without our own and without macros", () => {
  expect(linkedCrates("moss-phone-core v0.0.0 (/w/native/phone-core)\niroh v1.4.1\nbytes v1.10.0\nbytes v1.10.0 (*)\nserde_derive v1.0.0 (proc-macro)\n")).toEqual([
    { name: "bytes", version: "1.10.0" }, { name: "iroh", version: "1.4.1" }]);
});

test("the Swift packages that end up in the app", async () => {
  const names = swiftPackages(await Bun.file(new URL("../../apps/ios/Packages/MossPhoneKit/Package.resolved", import.meta.url)).text()).map((p) => p.name);
  expect(names).toContain("openui");
  expect(names).toContain("SwiftMath");
  expect(names).not.toContain("swift-syntax");
});

test("a module that points to its Android one is not listed twice", () => {
  expect(modules("a.b:c:1\na.b:c-android:1\n\nd.e:f:2\nproject :shared\n")).toEqual(["a.b:c-android:1", "d.e:f:2"]);
});

test("a POM's licence and whose it is", () => {
  const says = pomSays("<project><parent><groupId>g</groupId><artifactId>p</artifactId><version>3</version></parent><licenses><license><name>MIT</name><url>https://opensource.org/licenses/MIT</url></license></licenses><developers><developer><id>x</id><name>A &amp; B</name></developer></developers></project>");
  expect(says).toEqual({ licences: [{ name: "MIT", url: "https://opensource.org/licenses/MIT" }], holders: ["A & B"], parent: "g:p:3", only: false });
  expect(moduleLicence(says)?.text).toContain("Copyright (c) A & B");
  expect(moduleLicence({ licences: [{ name: "LGPL-2.1-or-later", url: "" }, { name: "Apache-2.0", url: "" }], holders: [] })?.licence).toBe("Apache-2.0");
  expect(moduleLicence({ licences: [{ name: "Some terms", url: "" }], holders: ["A"] })).toBeUndefined();
});

test("a text is there once, and a part without one is named", () => {
  const parts = [{ name: "b", version: "1", licence: "MIT", texts: ["same  \n"] }, { name: "A", version: "2", licence: "MIT", texts: ["same", "more"] }, { name: "c", version: "3", licence: "", texts: [""] }];
  expect(listed(parts.slice(0, 2))).toEqual({ parts: [{ name: "A", version: "2", licence: "MIT", texts: [0, 1] }, { name: "b", version: "1", licence: "MIT", texts: [0] }], texts: ["same", "more"] });
  expect(without(parts)).toEqual(["c 3"]);
});
