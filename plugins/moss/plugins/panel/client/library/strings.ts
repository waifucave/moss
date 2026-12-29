import { windowWords, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import en from "../../locales/en.json" with { type: "json" };
import type { LibraryFilter, LibraryFrom, LibraryKind, LibrarySort } from "./types";

const t = windowWords(en.strings);

const FROM: Record<LibraryFrom, string> = { get all() { return t("moss.panel.library.from.all"); }, get sessions() { return t("moss.panel.library.from.sessions"); }, get own() { return t("moss.panel.library.from.own"); }, get "by.bots"() { return t("moss.panel.library.from.bots"); }, get "by.sessions"() { return t("moss.panel.library.from.bySessions"); }, get "by.person"() { return t("moss.panel.library.from.own"); } };
const SORTS: Record<LibrarySort, string> = { get newest() { return t("moss.panel.library.sorts.newest"); }, get oldest() { return t("moss.panel.library.sorts.oldest"); }, get name() { return t("moss.panel.library.sorts.name"); } };
const FILTERS: Record<LibraryFilter, string> = { get all() { return t("moss.panel.library.filters.all"); }, get page() { return t("moss.panel.library.filters.page"); }, get document() { return t("moss.panel.library.filters.document"); }, get sheet() { return t("moss.panel.library.filters.sheet"); }, get slides() { return t("moss.panel.library.filters.slides"); }, get picture() { return t("moss.panel.library.filters.picture"); }, get video() { return t("moss.panel.library.filters.video"); }, get other() { return t("moss.panel.library.filters.other"); } };
const KINDS: Record<LibraryKind, string> = { get page() { return t("moss.panel.library.kinds.page"); }, get document() { return t("moss.panel.library.kinds.document"); }, get sheet() { return t("moss.panel.library.kinds.sheet"); }, get slides() { return t("moss.panel.library.kinds.slides"); }, get picture() { return t("moss.panel.library.kinds.picture"); }, get video() { return t("moss.panel.library.kinds.video"); }, get sound() { return t("moss.panel.library.kinds.sound"); }, get file() { return t("moss.panel.library.kinds.file"); } };

export const L = {
  get title() { return t("moss.panel.library.title"); },
  get search() { return t("moss.panel.library.search"); },
  from: FROM,
  get whose() { return t("moss.panel.library.whose"); },
  get bots() { return t("moss.panel.library.bots"); },
  get sort() { return t("moss.panel.library.sort"); },
  sorts: SORTS,
  get filters() { return t("moss.panel.library.filters"); },
  filter: FILTERS,
  kind: KINDS,
  get look() { return t("moss.panel.library.look"); },
  get grid() { return t("moss.panel.library.grid"); },
  get list() { return t("moss.panel.library.list"); },
  get files() { return t("moss.panel.library.files"); },
  get none() { return t("moss.panel.library.none"); },
  get noneMade() { return t("moss.panel.library.noneMade"); },
  get noMatch() { return t("moss.panel.library.noMatch"); },
  get loading() { return t("moss.panel.library.loading"); },
  get more() { return t("moss.panel.library.more"); },
  off: (computer: string) => t("moss.panel.library.off", { computer }),
  get untitled() { return t("moss.panel.library.untitled"); },
  get untitledChat() { return t("moss.panel.library.untitledChat"); },
  get close() { return t("moss.panel.library.close"); },
  get edit() { return t("moss.panel.library.edit"); },
  get open() { return t("moss.panel.library.open"); },
  get openPage() { return t("moss.panel.library.openPage"); },
  get source() { return t("moss.panel.library.source"); },
  get partsAway() { return t("moss.panel.library.partsAway"); },
  get reveal() { return t("moss.panel.library.reveal"); },
  get session() { return t("moss.panel.library.session"); },
  get chat() { return t("moss.panel.library.chat"); },
  get create() { return t("moss.panel.library.create"); },
  get makeNew() { return t("moss.panel.library.makeNew"); },
  get plugins() { return t("moss.panel.library.plugins"); },
  get yours() { return t("moss.panel.library.yours"); },
  yourHome: (folder: string) => t("moss.panel.library.yourHome", { folder }),
  get start() { return t("moss.panel.library.start"); },
  get name() { return t("moss.panel.library.name"); },
  get notSaved() { return t("moss.panel.library.notSaved"); },
  untitledFile: (title: string) => t("moss.panel.library.untitledFile", { title: title.toLowerCase().replace(/s$/, "") }),
  unsaved: (name: string) => t("moss.panel.library.unsaved", { name }),
  get stay() { return t("moss.panel.library.stay"); },
  get save() { return t("moss.panel.library.save"); },
  get nameIt() { return t("moss.panel.library.nameIt"); },
  get leave() { return t("moss.panel.library.leave"); },
  get byYou() { return t("moss.panel.library.byYou"); },
  get noConversation() { return t("moss.panel.library.noConversation"); },
  get remove() { return t("moss.panel.library.remove"); },
  get keep() { return t("moss.panel.library.keep"); },
  removeAsk: (name: string, on: string) => t("moss.panel.library.removeAsk", { name, on }),
  get removeFailed() { return t("moss.panel.library.removeFailed"); },
  space: (bytes: number, on: string) => t("moss.panel.library.space", { value1: sizeOf(bytes), on }),
  offLong: (name: string, computer: string) => t("moss.panel.library.offLong", { name, computer }),
  get noView() { return t("moss.panel.library.noView"); },
  get noPage() { return t("moss.panel.library.noPage"); },
  get cut() { return t("moss.panel.library.cut"); },
  get failed() { return t("moss.panel.library.failed"); },
};

/** "just now", "5 min ago", "3 h ago", "4 d ago", then a date. */
export function when(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return t("moss.panel.library.now");
  if (min < 60) return t("moss.panel.library.minutes", { min });
  if (min < 24 * 60) return t("moss.panel.library.hours", { hours: Math.floor(min / 60) });
  if (min < 7 * 24 * 60) return t("moss.panel.library.days", { days: Math.floor(min / (24 * 60)) });
  const year = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(windowLanguage(), { month: "short", day: "numeric", ...(year ? {} : { year: "numeric" }) }).format(at);
}

export function sizeOf(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes / 1_000, u = 0;
  while (n >= 999.5 && u < units.length - 1) { n /= 1_000; u++; }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[u]}`;
}
