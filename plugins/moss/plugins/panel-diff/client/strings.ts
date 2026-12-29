import { windowWords } from "@waifucave/moss-plugin-sdk/ui";
import en from "../locales/en.json" with { type: "json" };

const t = windowWords(en.strings);

export const S = {
  compare: (base: string, target: string) => t("moss.panel-diff.compare", { base, target }),
  get workingTree() { return t("moss.panel-diff.workingTree"); },
  get layout() { return t("moss.panel-diff.layout"); },
  get menu() { return t("moss.panel-diff.menu"); },
  get unified() { return t("moss.panel-diff.unified"); },
  get split() { return t("moss.panel-diff.split"); },
  get files() { return t("moss.panel-diff.files"); },
  open: (path: string) => t("moss.panel-diff.open", { path }),
  fileMenu: (path: string) => t("moss.panel-diff.fileMenu", { path }),
  get openFile() { return t("moss.panel-diff.openFile"); },
  get asSeen() { return t("moss.panel-diff.asSeen"); },
  get notSeen() { return t("moss.panel-diff.notSeen"); },
  get copyPath() { return t("moss.panel-diff.copyPath"); },
  fold: (path: string) => t("moss.panel-diff.fold", { path }),
  unfold: (path: string) => t("moss.panel-diff.unfold", { path }),
  get tooLarge() { return t("moss.panel-diff.tooLarge"); },
  get hiddenWarning() { return t("moss.panel-diff.hiddenWarning"); },
  hiddenMark: (code: string, name: string) => t("moss.panel-diff.hiddenMark", { code, name }),
  get binary() { return t("moss.panel-diff.binary"); },
  renamed: (from: string) => t("moss.panel-diff.renamed", { from }),
  stat: (added: number, removed: number) => [t("moss.panel-diff.added", { count: added }), t("moss.panel-diff.removed", { count: removed })].join(", "),
  status: { get added() { return t("moss.panel-diff.status.added"); }, get modified() { return t("moss.panel-diff.status.modified"); }, get deleted() { return t("moss.panel-diff.status.deleted"); }, get renamed() { return t("moss.panel-diff.status.renamed"); } } as const,
  get base() { return t("moss.panel-diff.base"); },
  get seen() { return t("moss.panel-diff.seen"); },
  markSeen: (path: string, seen: boolean) => (seen ? t("moss.panel-diff.markSeenYes", { path }) : t("moss.panel-diff.markSeenNo", { path })),
  more: (count: number) => t("moss.panel-diff.more", { count }),
  get rest() { return t("moss.panel-diff.rest"); },
  get target() { return t("moss.panel-diff.target"); },
  /** The engine's reason for an empty comparison: the ones it says in a fixed sentence are said in the window's language. */
  notice: (said: string) => {
    const known = (["moss.panel-diff.noGit", "moss.panel-diff.noRepository"] as const).find((k) => en.strings[k] === said);
    return known === undefined ? said : t(known);
  },
  get none() { return t("moss.panel-diff.none"); },
  get reading() { return t("moss.panel-diff.reading"); },
  get tooLong() { return t("moss.panel-diff.tooLong"); },
  get whatLong() { return t("moss.panel-diff.whatLong"); },
  get turnLong() { return t("moss.panel-diff.turnLong"); },
  get shows() { return t("moss.panel-diff.shows"); },
  get showTurn() { return t("moss.panel-diff.showTurn"); },
  get showSession() { return t("moss.panel-diff.showSession"); },
  get notKept() { return t("moss.panel-diff.notKept"); },
  get partKept() { return t("moss.panel-diff.partKept"); },
  get dropped() { return t("moss.panel-diff.dropped"); },
  without: (paths: readonly string[]) => (paths.length === 1 ? t("moss.panel-diff.withoutYes", { value1: paths[0]!.split("/").pop()! }) : t("moss.panel-diff.withoutNo", { value1: paths.length })),
  refused: (why: string) => t("moss.panel-diff.refused", { why: why.slice(0, 300) }),
};
