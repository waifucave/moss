// Both apps' sealed pages rendered from the engine's own question, without a
// live approval channel or any user's files. Only on the Linux picture runner.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ownCardPage as moss } from "../../apps/moss/src/main/sealed-pages";
import { ownCardPage as code } from "../../apps/desktop/src/main/sealed-pages";
import { claudeInstallCard } from "../../packages/core/src/registry/ok-cards";
import { cardSay } from "../../packages/core/src/approvals/card-words";

export async function installCardPictures(out: string, root: string): Promise<string[]> {
  const pictures: string[] = [];
  const source = "/examples/marketplaces/greenhouse";
  for (const [app, draw] of [["moss", moss], ["code", code]] as const) {
    for (const language of ["en", "ja"]) {
      const request = claudeInstallCard("fern@plants", source, "user", undefined, language);
      const options = [...request.options!];
      const say = cardSay({ effect: request.effect, computers: request.computers, words: request.words,
        card: { kind: "plugin-ok", fields: request.fields, options } });
      const html = draw({ cardId: "c1", token: "", origin: "user", issuedAt: 1, expiresAt: null, fields: request.fields, options, say, language });
      if (!html.split('<details class="all"')[0]!.includes(source)) throw new Error(app + " did not show the marketplace source");
      const file = join(root, "install-" + app + "-" + language + ".html");
      writeFileSync(file, html);
      for (const theme of ["light", "dark"]) {
        const name = "install-" + app + "-" + language + "-" + theme + ".png";
        const proc = Bun.spawn(["google-chrome", "--headless", "--no-first-run", "--disable-background-networking",
          "--user-data-dir=" + join(root, "card-profile-" + theme), "--window-size=540,460", "--force-device-scale-factor=2",
          ...(theme === "dark" ? ["--force-dark-mode"] : []), "--screenshot=" + join(out, name), pathToFileURL(file).href],
          { stdout: "ignore", stderr: "inherit" });
        if (await proc.exited !== 0) throw new Error("Could not draw " + name);
        const png = readFileSync(join(out, name));
        pictures.push(name);
        console.log("@@BEGIN editors", name, png.length, createHash("sha256").update(png).digest("hex"));
        for (const row of png.toString("base64").match(/.{1,3000}/g)!) console.log("@@D " + row);
        console.log("@@END editors", name);
      }
    }
  }
  return pictures;
}
