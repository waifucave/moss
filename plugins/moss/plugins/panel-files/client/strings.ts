import { windowWords } from "@waifucave/moss-plugin-sdk/ui";
import en from "../locales/en.json" with { type: "json" };

const t = windowWords(en.strings);

export const S = {
  get tree() { return t("moss.panel-files.tree"); },
  get filter() { return t("moss.panel-files.filter"); },
  get filterHint() { return t("moss.panel-files.filterHint"); },
  get noMatch() { return t("moss.panel-files.noMatch"); },
  matches: (query: string) => t("moss.panel-files.matches", { query }),
  noInside: (query: string) => t("moss.panel-files.noInside", { query }),
  get truncated() { return t("moss.panel-files.truncated"); },
  match: (path: string, line: number) => t("moss.panel-files.match", { path, line }),
  get emptyTitle() { return t("moss.panel-files.emptyTitle"); },
  get emptyText() { return t("moss.panel-files.emptyText"); },
  get chatFiles() { return t("moss.panel-files.chatFiles"); },
  title: (folder: string, computer: string) => t("moss.panel-files.title", { folder, computer }),
  on: (computer: string) => t("moss.panel-files.on", { computer }),
  get hiddenWarning() { return t("moss.panel-files.hiddenWarning"); },
  hiddenMark: (code: string, name: string) => t("moss.panel-files.hiddenMark", { code, name }),
  get loading() { return t("moss.panel-files.loading"); },
  get reading() { return t("moss.panel-files.reading"); },
  get failed() { return t("moss.panel-files.failed"); },
  get unreadFolder() { return t("moss.panel-files.unreadFolder"); },
  get searchFailed() { return t("moss.panel-files.searchFailed"); },
  get retry() { return t("moss.panel-files.retry"); },
  get first() { return t("moss.panel-files.first"); },
  get previous() { return t("moss.panel-files.previous"); },
  get next() { return t("moss.panel-files.next"); },
  get last() { return t("moss.panel-files.last"); },
  get page() { return t("moss.panel-files.page"); },
  noPreview: (type: string) => t("moss.panel-files.noPreview", { type }),
  openWith: (path: string) => t("moss.panel-files.openWith", { path }),
  preview: (path: string) => t("moss.panel-files.preview", { path }),
  viewer: (path: string) => t("moss.panel-files.viewer", { path }),
  fold: (name: string) => t("moss.panel-files.fold", { name }),
  unfold: (name: string) => t("moss.panel-files.unfold", { name }),
};
