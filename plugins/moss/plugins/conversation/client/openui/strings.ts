import { windowWords, windowList } from "@waifucave/moss-plugin-sdk/ui";
import en from "../../locales/en.json" with { type: "json" };

const t = windowWords(en.strings);

// The words the reply's interface draws itself (everything else in it is the bot's).
export const UI = {
  get region() { return t("moss.conversation.openui.region"); },
  get noValue() { return t("moss.conversation.openui.noValue"); },
  get yes() { return t("moss.conversation.openui.yes"); },
  chart: (kind: "bar" | "line", title: string | undefined, series: readonly string[], labels: readonly string[]) =>
    t("moss.conversation.openui.chart", {
      kind: t(kind === "bar" ? "moss.conversation.openui.bar" : "moss.conversation.openui.line"),
      title: title ? t("moss.conversation.openui.title", { title }) : "",
      series: windowList(series, series.join(", ")), count: series.length, labels: windowList(labels, labels.join(", ")),
    }),
  get selectPlaceholder() { return t("moss.conversation.openui.selectPlaceholder"); },
} as const;
