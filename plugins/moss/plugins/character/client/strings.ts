import { windowWords } from "@waifucave/moss-plugin-sdk/ui";
import en from "../locales/en.json" with { type: "json" };

const t = windowWords(en.strings);

// The avatar plugin's words: its panel, its window on the screen and its Settings section.
export const S = {
  get notKept() { return t("moss.character.notKept"); },
  get noFigure() { return t("moss.character.noFigure"); },
  noRenderer: (format: string) => t("moss.character.noRenderer", { format }),
  get tookTooLong() { return t("moss.character.tookTooLong"); },
  get settingsDetail() { return t("moss.character.settingsDetail"); },
  get pick() { return t("moss.character.pick"); },
  get none() { return t("moss.character.none"); },
  from: (by: string) => t("moss.character.from", { by }),
  get own() { return t("moss.character.own"); },
  notDrawn: (format: string) => t("moss.character.notDrawn", { format }),
  get onScreen() { return t("moss.character.onScreen"); },
  get onScreenDetail() { return t("moss.character.onScreenDetail"); },
  get overFullScreen() { return t("moss.character.overFullScreen"); },
  get overFullScreenDetail() { return t("moss.character.overFullScreenDetail"); },
  get inPictures() { return t("moss.character.inPictures"); },
  get inPicturesDetail() { return t("moss.character.inPicturesDetail"); },
  onScreenLabel: (name: string) => t("moss.character.onScreenLabel", { name }),
  menuChat: (name: string) => t("moss.character.menu.chat", { name }),
  get menuSize() { return t("moss.character.menu.size"); },
  get sizeSmall() { return t("moss.character.menu.size.small"); },
  get sizeMedium() { return t("moss.character.menu.size.medium"); },
  get sizeLarge() { return t("moss.character.menu.size.large"); },
  get sizeLargest() { return t("moss.character.menu.size.largest"); },
  get menuParts() { return t("moss.character.menu.parts"); },
  get menuHide() { return t("moss.character.menu.hide"); },
  get menuWhere() { return t("moss.character.menu.where"); },
  get menuOff() { return t("moss.character.menu.off"); },
  get followBots() { return t("moss.character.followBots"); },
  get yours() { return t("moss.character.yours"); },
  get yoursDetail() { return t("moss.character.yoursDetail"); },
  get addFolder() { return t("moss.character.addFolder"); },
  get addFile() { return t("moss.character.addFile"); },
  remove: (name: string) => t("moss.character.remove", { name }),
  get adding() { return t("moss.character.adding"); },
  added: (name: string) => t("moss.character.added", { name }),
  get license() { return t("moss.character.license"); },
} as const;
