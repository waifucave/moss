// The words the reply's interface draws itself (everything else in it is the bot's).
export const UI = {
  region: "Interface from the bot",
  noValue: "(none)",
  yes: "Yes",
  chart: (kind: "bar" | "line", title: string | undefined, series: readonly string[], labels: readonly string[]) =>
    `${kind === "bar" ? "Bar" : "Line"} chart${title ? `: ${title}` : ""}. ${series.length === 1 ? "Series" : "Series:"} ${series.join(", ")}; labels ${labels.join(", ")}.`,
  selectPlaceholder: "Choose…",
} as const;
