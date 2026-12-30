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

test("Slides, Documents and Photo carry one and the same emoji face and ship its OFL", () => {
  const blobs = new Set<string>();
  for (const [id, folder] of [["deckcraft", "crates/fonts"], ["wordcraft", "crates/fonts"], ["photocraft", "crates/text"]] as const) {
    const assets = pins.editors[id]!.assets, face = assets?.files[`${folder}/moss-fonts/NotoEmoji.ttf`];
    expect(face?.from, id).toBe("ofl/notoemoji/NotoEmoji[wght].ttf");
    blobs.add(`${assets?.commit} ${face?.blob}`);
    expect(assets?.notices?.["OFL-NotoEmoji.txt"], id).toBe(`${folder}/moss-fonts/OFL-NotoEmoji.txt`);
  }
  expect(blobs.size).toBe(1);
});
