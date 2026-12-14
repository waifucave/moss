// The gallery's static page has no `/_t/` route: a plugin's picture on a story's image is pointed at the file build.ts copied beside
// index.html, however React gives the image its `src` (the attribute when it makes the element, the property when it mounts it).
import { describe, expect, test } from "bun:test";
import { installPluginAssetRewrite, pluginAssetSrc } from "../gallery/plugin-assets";

const SPEAK = "/_t/moss-voice/assets/speak.svg";
const FILE = "plugin-assets/moss-voice/assets/speak.svg";

describe("a plugin's picture in the gallery", () => {
  test("the route becomes the copied file, and any other address stays", () => {
    expect(pluginAssetSrc(SPEAK)).toBe(FILE);
    expect(pluginAssetSrc("https://example.test/a.png")).toBe("https://example.test/a.png");
    expect(pluginAssetSrc("data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
  });

  // The property way (React's `instance.src = …` at mount) has no row: the test DOM's `src` setter writes the attribute itself, so a row
  // would pass without the property patch. The gallery job's picture, and its console-error check, are its proof.
  test("an image's src is the copied file when set as an attribute", () => {
    installPluginAssetRewrite();
    const img = document.createElement("img");
    img.setAttribute("src", SPEAK);
    expect(img.getAttribute("src")).toBe(FILE);
  });
});
