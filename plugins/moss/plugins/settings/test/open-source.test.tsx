// The open-source credits in MOSS Code's Settings (client/OpenSource.tsx): what ships with MOSS unmodified (held equal to the plugins' build pins),
// and on Windows WinFsp's notice and its repository's address.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OpenSourceRow, SHIPPED, WINFSP_CREDIT, WINFSP_REPOSITORY } from "../client/OpenSource";

afterEach(cleanup);

describe("the open-source software row", () => {
  test("on Windows: WinFsp's notice and its repository's address", () => {
    const { container } = render(<OpenSourceRow windows />);
    expect(container.textContent).toContain(WINFSP_CREDIT);
    expect(container.querySelector("[data-winfsp-link]")?.textContent).toBe(WINFSP_REPOSITORY);
  });

  test("its address is a link that opens in the person's browser", () => {
    const opened: string[] = [];
    const { container } = render(<OpenSourceRow windows onOpenLink={(u) => opened.push(u)} />);
    const link = container.querySelector("a[data-winfsp-link]")!;
    expect(link.getAttribute("href")).toBe(WINFSP_REPOSITORY);
    fireEvent.click(link);
    expect(opened).toEqual([WINFSP_REPOSITORY]);
  });

  test("in WinFsp's own words", () => {
    expect(WINFSP_CREDIT).toBe("WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos");
    expect(WINFSP_REPOSITORY).toBe("https://github.com/winfsp/winfsp");
  });

  test("elsewhere: no WinFsp, but what ships with MOSS is listed", () => {
    const { container } = render(<OpenSourceRow windows={false} />);
    expect(container.querySelector("[data-winfsp-link]")).toBeNull();
    expect(container.textContent).not.toContain("WinFsp");
    expect([...container.querySelectorAll("[data-shipped]")].map((e) => e.getAttribute("data-shipped"))).toEqual(SHIPPED.map((x) => x.name));
  });

  test("every shipped build is listed with the version its plugin pins, and every pin is listed", () => {
    const root = join(import.meta.dir, "..", "..", "..", "..");
    const pins: { repo: string; version: string }[] = [];
    for (const plugin of ["office", "creative", "media", "mochi-maker"]) {
      const build = JSON.parse(readFileSync(join(root, plugin, "moss.build.json"), "utf8")) as { fetch: Record<string, { url: string }[]> };
      for (const entries of Object.values(build.fetch)) for (const e of entries) {
        const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\/v([^/]+)\//.exec(e.url);
        if (m !== null) pins.push({ repo: m[1]!, version: m[2]! });
      }
    }
    for (const p of pins) expect(SHIPPED.some((x) => x.repository === p.repo && x.version === p.version), `${p.repo} ${p.version}`).toBe(true);
    for (const x of SHIPPED) expect(pins.some((p) => p.repo === x.repository && p.version === x.version), x.name).toBe(true);
  });
});
