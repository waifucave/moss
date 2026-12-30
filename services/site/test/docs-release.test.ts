import { expect, test } from "bun:test";
import { readConfig, withSwitches } from "../src/config";
import { docsPages } from "../src/docs";

test("the release switch also covers the docs home, install instructions and search results", () => {
  for (const state of ["unreleased", "released"] as const) {
    const docs = docsPages(withSwitches(readConfig(undefined, null), { state }));
    const notice = /not released yet|isn't released yet|nothing to download today/i;
    for (const url of ["/docs/", "/docs/install/"]) {
      expect(notice.test(docs.pages.find(p => p.url === url)!.body.html)).toBe(state === "unreleased");
    }
    expect(notice.test(JSON.stringify(docs.search))).toBe(state === "unreleased");
  }
});
