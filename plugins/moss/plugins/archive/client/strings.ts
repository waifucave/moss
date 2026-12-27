import { windowWords } from "@waifucave/moss-plugin-sdk/ui";
import en from "../locales/en.json" with { type: "json" };

const t = windowWords(en.strings);

export const S = {
  get title() { return t("moss.archive.title"); },
  get search() { return t("moss.archive.search"); },
  get sessions() { return t("moss.archive.sessions"); },
  get loading() { return t("moss.archive.loading"); },
  none: (query: string) => (query ? t("moss.archive.noneYes", { query }) : t("moss.archive.noneNo")),
  get more() { return t("moss.archive.more"); },
  mode: { get code() { return t("moss.archive.mode.code"); }, get chat() { return t("moss.archive.mode.chat"); }, get dispatch() { return t("moss.archive.mode.dispatch"); } } as const,
  messages: (n: number) => t("moss.archive.messages", { count: n }),
  get untitled() { return t("moss.archive.untitled"); },
  get back() { return t("moss.archive.back"); },
  get readOnly() { return t("moss.archive.readOnly"); },
};
