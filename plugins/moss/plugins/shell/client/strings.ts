// Every string the window frame shows, in one place, for the move to `moss.` keys (plan, F-M3).
import { END_LABEL } from "@waifucave/moss-plugin-sdk/session-words";
export const S = {
  /** A session with no title yet (the canvas's wording, as the sidebar shows it). */
  untitled: "Untitled session",
  /** The strip of open sessions at the top of the window, its fixed first tab, and the words a tab's status mark says. */
  openSessions: "Open sessions",
  startTab: "Start page",
  tabNeedsYou: "Needs you",
  sessionMenu: (title: string) => `${title}: options`,
  /** A session in a window of its own: the tab's and the list's menu items. */
  openInWindow: "Open in its own window",
  showWindow: "Show its window",
  moveBack: "Move back to the main window",
  panelToggles: "Panels",
  resizePanel: "Resize the panel",
  resizeSidebar: "Resize the sidebar",
  showSidebarWaiting: "Show the sidebar: something is waiting for you",
  showSidebar: "Show the sidebar",
  hideSidebar: "Hide the sidebar",
  statusBar: "Status",
  dialogHeld: "Answer the waiting card first, then open it again.",
  // The panel host and its toggles.
  views: {
    session: "Session",
    terminal: "Terminal",
    diff: "Changes",
    browser: "Browser",
    files: "Files",
    agent: "Agent",
  } as Record<string, string>,
  /** A bot's tab's slim column. */
  botColumn: "Details",
  toggle: (label: string, open: boolean) => (open ? `Hide ${label}` : `Show ${label}`),
  more: "More panels",
  open: (label: string) => `Open ${label}`,
  /** The one button for the panels a plugin adds beyond the third. */
  otherPanels: "Other panels",
  close: (title: string) => `Close ${title}`,
  /** The panel's full-area button: what a press does. */
  panelFill: "Fill the window with the panel",
  panelSplit: "Back to the conversation and the panel",
  /** While an approval or a question waits, the conversation stays in view. */
  panelFillBlocked: "A question is waiting in the conversation",
  /** The question before a panel with unsaved work closes. */
  unsavedClose: (title: string) => `Close ${title}? It has changes that aren't saved.`,
  /** The question before a tab switch that would drop a panel with unsaved work. */
  unsavedLeave: (title: string) => `Leave this tab? ${title} has changes that aren't saved.`,
  leaveAnyway: "Leave anyway",
  keepOpen: "Keep open",
  closeAnyway: "Close anyway",
  panel: "Panel",
  /** The panel's tab row, its new-tab button, the options page and the bar's panel button. */
  panelTabs: "Panel tabs",
  newPanelTab: "New tab",
  /** The tab + opens, whose page is the type picker; the + menu's name, and its last item (the picker). */
  pickerTab: "New tab",
  newTabTypes: "Tab types",
  allTabTypes: "All tab types",
  morePanels: "More panels",
  panelOptions: "Open in the panel",
  noPanels: "No plugin adds a panel to this session yet.",
  panelButton: (shown: boolean) => (shown ? "Hide the panel" : "Show the panel"),
  empty: (title: string) => `No plugin shows the ${title.toLowerCase()} here yet`,
  emptyDetail: "Each panel comes from a plugin of its own. Install one that fills this panel, and it opens here.",
  findPlugin: "Find a plugin",
  // A bot's own replacement for a stock panel that did not draw: the stock one shows, with a way to try the bot's again.
  fellBack: (bot: string, title: string) => `${bot}'s ${title.toLowerCase()} panel didn't draw; showing MOSS's.`,
  tryAgain: (bot: string) => `Try ${bot}'s again`,
  showMoss: "Show MOSS's panel",
  useBots: (bot: string) => `Use ${bot}'s panel`,
  // The shell's own pages.
  editBot: (name: string) => `Edit ${name}`,
  newSession: "New session",
  startStopped: "The start page stopped. You can still start a session here.",
  newSessionDetail: "Pick a coding agent and a folder on this environment; it works there, and you see and steer it here.",
  pickAgent: "Agent",
  pickModel: "Model",
  pickEffort: "Effort",
  defaultEffort: "Default",
  agentsOwnDefault: (agent: string) => `${agent}'s own default`,
  folder: "Folder",
  noAgents: "No coding agent is installed yet. Add one from Plugins.",
  notInstalled: "not installed on this environment",
  pickFolder: "Choose a folder…",
  recentFolders: "Recent folders",
  changeFolder: "Choose another folder…",
  startSession: "Start",
  settings: "Settings",
  plugins: "Plugins",
  nothingHere: "Nothing here yet",
  nothingHereDetail: "No plugin fills this page. Find one that does, and it opens here.",
  loading: "Loading…",
  // An agent's live tab.
  agentStatus: {
    starting: "Starting",
    ready: "Ready",
    prompting: "Working",
    cancelling: "Stopping",
    idle: "Waiting for you",
    stopped: END_LABEL.stopped,
    failed: END_LABEL.failed,
  } as Record<string, string>,
  interrupt: "Interrupt",
  stop: "Stop",
  agentOn: (backend: string, computer: string) => `${backend} on ${computer}`,
};
