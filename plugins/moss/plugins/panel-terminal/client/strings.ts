import { windowWords } from "@waifucave/moss-plugin-sdk/ui";
import en from "../locales/en.json" with { type: "json" };

const t = windowWords(en.strings);

export const S = {
  get closeFailed() { return t("moss.panel-terminal.closeFailed"); },
  get failed() { return t("moss.panel-terminal.failed"); },
  get unheard() { return t("moss.panel-terminal.unheard"); },
  get retry() { return t("moss.panel-terminal.retry"); },
  get terminals() { return t("moss.panel-terminal.terminals"); },
  get newTerminal() { return t("moss.panel-terminal.newTerminal"); },
  close: (title: string) => t("moss.panel-terminal.close", { title }),
  output: (title: string) => t("moss.panel-terminal.output", { title }),
  exited: (code: number) => t("moss.panel-terminal.exited", { code }),
  get leaveHint() { return t("moss.panel-terminal.leaveHint"); },
  away: (environment: string) => t("moss.panel-terminal.away", { environment }),
  get noConsole() { return t("moss.panel-terminal.noConsole"); },
};
