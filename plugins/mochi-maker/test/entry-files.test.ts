// `entryFiles` reads the files an editor build loads from its `index.html`. The fixture's shape comes from Mochi Maker's
// source page (`packages/editor/index.html`, a module script and a `./` base) and from how Vite 8 rewrites it with `base: './'`
// (hashed `assets/` names, `crossorigin` on the script and the links, module preloads for shared chunks): it is not the
// downloaded release file, which is not fetched here.
import { describe, expect, test } from "bun:test";
import { entryFiles, insidePath } from "../shared/entry-files";

const BUILT = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Mochi Maker</title>
    <link rel="icon" type="image/svg+xml" href="./mochi-maker.svg" />
    <script type="module" crossorigin src="./assets/index-AbC123xy.js"></script>
    <link rel="modulepreload" crossorigin href="./assets/vendor-9f8e7d6c.js">
    <link rel="stylesheet" crossorigin href="./assets/index-XyZ789ab.css">
  </head>
  <body>
    <div id="app"></div>
  </body>
</html>`;

describe("entryFiles", () => {
  test("the built page's script, stylesheet and preload, in document order, relative to the build's top", () => {
    expect(entryFiles(BUILT)).toEqual({ scripts: ["assets/index-AbC123xy.js"], styles: ["assets/index-XyZ789ab.css"], preloads: ["assets/vendor-9f8e7d6c.js"] });
  });

  test("attribute order and quoting do not matter", () => {
    const html = `<script src='./assets/a.js' type=module crossorigin></script>
      <SCRIPT CROSSORIGIN TYPE="module" SRC="assets/b.js"></SCRIPT>
      <link href=./assets/c.css rel=stylesheet>
      <link crossorigin href='./assets/d.css' rel='stylesheet'>
      <link href="./assets/e.js" rel="modulepreload">
      <link rel="preload stylesheet" href="./assets/f.css">`;
    expect(entryFiles(html)).toEqual({ scripts: ["assets/a.js", "assets/b.js"], styles: ["assets/c.css", "assets/d.css", "assets/f.css"], preloads: ["assets/e.js"] });
  });

  test("scripts that are not module scripts, inline scripts and other links are left out", () => {
    const html = `<script src="./classic.js"></script><script type="module">import "./x.js"</script><link rel="icon" href="./i.svg"><link rel="manifest" href="./m.json">`;
    expect(entryFiles(html)).toEqual({ scripts: [], styles: [], preloads: [] });
  });

  test("an absolute path, an address, a protocol-relative one, a backslash or a .. is refused", () => {
    for (const bad of ["/assets/a.js", "https://cdn.example/a.js", "//cdn.example/a.js", "../a.js", "assets/../../a.js", "assets\\a.js", "data:text/javascript,1", "./", "assets/%2e%2e/a.js", "assets/a%2fb.js"]) {
      expect(() => entryFiles(`<script type="module" src="${bad}"></script>`)).toThrow(/not a path inside the editor/);
      expect(() => entryFiles(`<link rel="stylesheet" href="${bad}">`)).toThrow(/not a path inside the editor/);
    }
  });

  test("a query or fragment is dropped, a leading ./ is taken off", () => {
    expect(insidePath("./assets/a.js?v=2")).toBe("assets/a.js");
    expect(insidePath("././assets/a.js#x")).toBe("assets/a.js");
  });
});
