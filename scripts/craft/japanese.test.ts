import { expect, test } from "bun:test";
import { embeddedFaces, readPins, type FontRow } from "./prepare";
import { fontLicences } from "./stage-web";

const pins = readPins();
const jp: FontRow = {
  family: "BIZ UDPGothic", style: "Regular", file: "fonts/biz-ud-pgothic/BIZUDPGothic-Regular.ttf",
  scripts: "Jpan,Latn", licence: "OFL-1.1", licenceFile: "fonts/biz-ud-pgothic/OFL.txt", sha256: "0".repeat(64),
};

for (const [id, pin] of Object.entries(pins.editors)) {
  test(id + " carries a Japanese web face and its matching OFL notice", () => {
    const faces = embeddedFaces(id, [jp]);
    if (pin.craftFonts && faces.includes(jp)) {
      expect(Object.values(fontLicences(faces))).toContain(jp.licenceFile);
    } else {
      const assets = pin.assets!;
      const path = Object.keys(assets?.files ?? {}).find(k => k.endsWith("/NotoSansJP.ttf"));
      expect(path).toBeDefined();
      expect(assets.files[path!]!.from).toBe("ofl/notosansjp/NotoSansJP[wght].ttf");
      expect(assets.files[assets.notices!["OFL-NotoSansJP.txt"]!]!.from).toBe("ofl/notosansjp/OFL.txt");
    }
  });
}

test("Slides carries an emoji fallback after Japanese text and ships its OFL", () => {
  const assets = pins.editors.deckcraft!.assets;
  expect(assets?.files["crates/fonts/moss-fonts/NotoEmoji.ttf"]?.from).toBe("ofl/notoemoji/NotoEmoji[wght].ttf");
  expect(assets?.notices?.["OFL-NotoEmoji.txt"]).toBe("crates/fonts/moss-fonts/OFL-NotoEmoji.txt");
});
