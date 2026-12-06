// The port a home's link had last time (`<home>/run/link-port`): kept, read back, and anything that isn't a port means any port.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundLinkPort, linkPortFile, linkPortLine, parseLinkPort, readLinkPort, writeLinkPort } from "../link-port";

describe("the link's port kept for the next start", () => {
  test("a port written is read back; no file is no port", () => {
    const home = mkdtempSync(join(tmpdir(), "moss-h-port-"));
    expect(readLinkPort(home)).toEqual({});
    writeLinkPort(home, 50123);
    expect(readLinkPort(home)).toEqual({ port: 50123 });
  });

  test("a file that holds no port, one out of range, or one too long is unreadable: any port, said in one line", () => {
    const home = mkdtempSync(join(tmpdir(), "moss-h-port-bad-"));
    mkdirSync(join(home, "run"), { recursive: true });
    for (const text of ["", "abc", "0", "65536", "-1", "12 34", "1".repeat(40)]) {
      writeFileSync(linkPortFile(home), text);
      expect(readLinkPort(home)).toEqual({ unreadable: true });
    }
    expect(linkPortLine({ unreadable: true }, 40000)).toContain("couldn't be read; the link started on port 40000");
  });

  test("the bound port from the net report, and a line only when it isn't the one asked for", () => {
    expect(parseLinkPort(" 443\n")).toBe(443);
    expect(boundLinkPort(["192.168.1.4:50123", "[fe80::1]:50123"])).toBe(50123);
    expect(boundLinkPort(["[::1]:6000"])).toBe(6000);
    expect(boundLinkPort([])).toBeUndefined();
    expect(linkPortLine({}, 50123)).toBeUndefined();
    expect(linkPortLine({ port: 50123 }, 50123)).toBeUndefined();
    expect(linkPortLine({ port: 50123 }, 61000)).toBe("[links] port 50123, which this home's link had last time, is taken; the link started on port 61000");
  });
});
