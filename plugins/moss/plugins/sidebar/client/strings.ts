import { windowWords, windowList } from "@waifucave/moss-plugin-sdk/ui";
import en from "../locales/en.json" with { type: "json" };
import type { AgentStatus } from "./types";

const t = windowWords(en.strings);

export const S = {
  get app() { return t("moss.sidebar.app"); },
  get nav() { return t("moss.sidebar.nav"); },
  get newSession() { return t("moss.sidebar.newSession"); },
  /** A session with no title yet (the canvas's and the archive's wording): never its raw id. */
  get untitled() { return t("moss.sidebar.untitled"); },
  get untitledChat() { return t("moss.sidebar.untitledChat"); },
  get chats() { return t("moss.sidebar.chats"); },
  get sides() { return t("moss.sidebar.sides"); },
  get sideChat() { return t("moss.sidebar.sideChat"); },
  get sideCode() { return t("moss.sidebar.sideCode"); },
  sideWaits: (side: string) => t("moss.sidebar.sideWaits", { side }),
  get recents() { return t("moss.sidebar.recents"); },
  get viewAll() { return t("moss.sidebar.viewAll"); },
  get viewFewer() { return t("moss.sidebar.viewFewer"); },
  get noChats() { return t("moss.sidebar.noChats"); },
  newSessionIn: (project: string) => t("moss.sidebar.newSessionIn", { project }),
  get deleteSession() { return t("moss.sidebar.deleteSession"); },
  get takeOffLists() { return t("moss.sidebar.takeOffLists"); },
  get toEnvironment() { return t("moss.sidebar.toEnvironment"); },
  get toProject() { return t("moss.sidebar.toProject"); },
  get newProject() { return t("moss.sidebar.newProject"); },
  get refusedSeen() { return t("moss.sidebar.refusedSeen"); },
  get notMoved() { return t("moss.sidebar.notMoved"); },
  get notDone() { return t("moss.sidebar.notDone"); },
  get move() { return t("moss.sidebar.move"); },
  menuOf: (title: string) => t("moss.sidebar.menuOf", { title }),
  get openPr() { return t("moss.sidebar.openPr"); },
  get pin() { return t("moss.sidebar.pin"); },
  get markUnread() { return t("moss.sidebar.markUnread"); },
  get unread() { return t("moss.sidebar.unread"); },
  get unpin() { return t("moss.sidebar.unpin"); },
  get rename() { return t("moss.sidebar.rename"); },
  get label() { return t("moss.sidebar.label"); },
  get labelNew() { return t("moss.sidebar.labelNew"); },
  get labelNone() { return t("moss.sidebar.labelNone"); },
  labelName: (title: string) => t("moss.sidebar.labelName", { title }),
  renameLabel: (title: string) => t("moss.sidebar.renameLabel", { title }),
  get openIn() { return t("moss.sidebar.openIn"); },
  get openInFolder() { return t("moss.sidebar.openInFolder"); },
  get permissions() { return t("moss.sidebar.permissions"); },
  inWorktree: (branch: string | undefined) => (branch === undefined ? t("moss.sidebar.inWorktreeYes") : t("moss.sidebar.inWorktreeNo", { branch })),
  get branchOff() { return t("moss.sidebar.branchOff"); },
  get transcript() { return t("moss.sidebar.transcript"); },
  transcriptViews: { get short() { return t("moss.sidebar.transcriptViews.short"); }, get standard() { return t("moss.sidebar.transcriptViews.standard"); }, get all() { return t("moss.sidebar.transcriptViews.all"); } } as const,
  get transcriptKey() { return t("moss.sidebar.transcriptKey"); },
  get sessionMore() { return t("moss.sidebar.sessionMore"); },
  get copyId() { return t("moss.sidebar.copyId"); },
  get copyBranch() { return t("moss.sidebar.copyBranch"); },
  get exportSession() { return t("moss.sidebar.exportSession"); },
  get keepAwake() { return t("moss.sidebar.keepAwake"); },
  get archive() { return t("moss.sidebar.archive"); },
  get putBack() { return t("moss.sidebar.putBack"); },
  get archived() { return t("moss.sidebar.archived"); },
  /** A session in a window of its own: the row's mark and its menu's items. */
  get inOwnWindow() { return t("moss.sidebar.inOwnWindow"); },
  get openInWindow() { return t("moss.sidebar.openInWindow"); },
  get showWindow() { return t("moss.sidebar.showWindow"); },
  get menu() { return t("moss.sidebar.menu"); },
  offlineOn: (name: string | undefined) => (name === undefined ? t("moss.sidebar.offlineOnYes") : t("moss.sidebar.offlineOnNo", { name })),
  onEnvironment: (name: string) => t("moss.sidebar.onEnvironment", { name }),
  get outside() { return t("moss.sidebar.outside"); },
  get findOutside() { return t("moss.sidebar.findOutside"); },
  get looking() { return t("moss.sidebar.looking"); },
  get noneOutside() { return t("moss.sidebar.noneOutside"); },
  notAsked: (agents: readonly string[]) => t("moss.sidebar.notAsked", { agents: windowList(agents, agents.join(" and ")) }),
  get notOpened() { return t("moss.sidebar.notOpened"); },
  get nestUnder() { return t("moss.sidebar.nestUnder"); },
  get toTop() { return t("moss.sidebar.toTop"); },
  get notNested() { return t("moss.sidebar.notNested"); },
  get searchSessions() { return t("moss.sidebar.searchSessions"); },
  get sessionsLimited() { return t("moss.sidebar.sessionsLimited"); },
  get noSuchSession() { return t("moss.sidebar.noSuchSession"); },
  get noFolder() { return t("moss.sidebar.noFolder"); },
  get search() { return t("moss.sidebar.search"); },
  get back() { return t("moss.sidebar.back"); },
  get forward() { return t("moss.sidebar.forward"); },
  get outputs() { return t("moss.sidebar.outputs"); },
  get projectsPage() { return t("moss.sidebar.projectsPage"); },
  get routinesPage() { return t("moss.sidebar.routinesPage"); },
  get plugins() { return t("moss.sidebar.plugins"); },
  get more() { return t("moss.sidebar.more"); },
  get projects() { return t("moss.sidebar.projects"); },
  get apps() { return t("moss.sidebar.apps"); },
  get settings() { return t("moss.sidebar.settings"); },
  account: (name: string) => t("moss.sidebar.account", { name }),
  get usage() { return t("moss.sidebar.usage"); },
  get language() { return t("moss.sidebar.language"); },
  get devices() { return t("moss.sidebar.devices"); },
  get keys() { return t("moss.sidebar.keys"); },
  get help() { return t("moss.sidebar.help"); },
  get feedback() { return t("moss.sidebar.feedback"); },
  get getApps() { return t("moss.sidebar.getApps"); },
  planUse: (line: string) => t("moss.sidebar.planUse", { line }),
  resets: (when: string) => t("moss.sidebar.resets", { when }),
  get collapse() { return t("moss.sidebar.collapse"); },
  fold: (name: string) => t("moss.sidebar.fold", { name }),
  unfold: (name: string) => t("moss.sidebar.unfold", { name }),
  close: (title: string) => t("moss.sidebar.close", { title }),
  branch: (branch: string, changes: number | undefined, added = 0, removed = 0) =>
    changes === undefined ? t("moss.sidebar.branchYes", { branch }) : t("moss.sidebar.branchChanged", { branch, count: changes }) +
      (added + removed > 0 ? t("moss.sidebar.diff", { added, removed }) : ""),
  prs: (count: number, state: string, checks: string | undefined) => t("moss.sidebar.prs", { count, state }) +
    (checks === undefined ? "" : t("moss.sidebar.checks", { checks })),
  get noSessions() { return t("moss.sidebar.noSessions"); },
  /** Nobody has to answer anything: it goes on by itself. */
  get talks() { return t("moss.sidebar.talks"); },
  get endTalk() { return t("moss.sidebar.endTalk"); },
  waitsForApp: (app: string, locked?: boolean) => (locked === true ? t("moss.sidebar.waitsForAppYes", { app }) : t("moss.sidebar.waitsForAppNo", { app })),
  agentStatus: {
    get running() { return t("moss.sidebar.agentStatus.running"); },
    get "needs-you"() { return t("moss.sidebar.agentStatus.needs-you"); },
    get completed() { return t("moss.sidebar.agentStatus.completed"); },
    get failed() { return t("moss.sidebar.agentStatus.failed"); },
    get crashed() { return t("moss.sidebar.agentStatus.crashed"); },
    get "sign-in"() { return t("moss.sidebar.agentStatus.sign-in"); },
    get stopped() { return t("moss.sidebar.agentStatus.stopped"); },
    get stalled() { return t("moss.sidebar.agentStatus.stalled"); },
    idle: "",
  } satisfies Record<AgentStatus | "idle", string>,
  get relaunch() { return t("moss.sidebar.relaunch"); },
  get relaunchBack() { return t("moss.sidebar.relaunchBack"); },
  get relaunching() { return t("moss.sidebar.relaunching"); },
  /** Pressed while something runs: what it waits for. */
  relaunchWaits: (w: { agents: number; bots: number; for?: "answer" | "unsaved" | "engine" }) => {
    const work = [w.agents > 0 ? t("moss.sidebar.agents", { count: w.agents }) : "", w.bots > 0 ? t("moss.sidebar.bots", { count: w.bots }) : ""].filter(Boolean);
    return work.length > 0 ? t("moss.sidebar.waiting", { work: windowList(work, work.join(" and ")) })
      : t(w.for === "answer" ? "moss.sidebar.waitAnswer" : w.for === "unsaved" ? "moss.sidebar.waitUnsaved" : "moss.sidebar.waitApp");
  },
  get safeMode() { return t("moss.sidebar.safeMode"); },
  get pluginManager() { return t("moss.sidebar.pluginManager"); },
  get paused() { return t("moss.sidebar.paused"); },
  get resume() { return t("moss.sidebar.resume"); },
  running: (main: string) => t("moss.sidebar.running", { main }),
  unreachable: (main: string) => t("moss.sidebar.unreachable", { main }),
  /** Behind the question mark on the paused line: the bots carry on when it is back, and how to run them here instead. */
  unreachableHelp: (main: string) => t("moss.sidebar.unreachableHelp", { main }),
  takeover: (main: string, here: string) => t("moss.sidebar.takeover", { main, here }),
  get offline() { return t("moss.sidebar.offline"); },
};

/** The engine's five status labels are display words. Keep the original label
 * for grouping, editing and sending back to the engine. */
export function labelText(value: string): string {
  switch (value) {
    case "Done": return t("moss.sidebar.dynamic.done");
    case "In progress": return t("moss.sidebar.dynamic.inProgress");
    case "Needs input": return t("moss.sidebar.dynamic.needsInput");
    case "Blocked": return t("moss.sidebar.dynamic.blocked");
    case "Ready for review": return t("moss.sidebar.dynamic.review");
    default: return value;
  }
}
